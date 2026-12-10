import { afterEach, describe, expect, it, vi } from "vitest";
import * as projectSession from "@karst/authoring/project-session";
import type { EmittedModule } from "@karst/client-compiler/source-only";
import { hashCanonicalId } from "@karst/crypto";
import {
  clientRevisionClaimManifestV1,
  clientRevisionClaimManifestV2,
  projectAssetContentIdV1,
  projectDeliveryIntentV4,
} from "@karst/authoring/project-session";
import {
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientModuleUrl,
  currentClientApplicationPlanV1,
  emptyRuntimeSignalPlanV1,
  nativeSolidDataOperationsEntryBytesOf,
} from "@karst/atlas";
import { normalizeProjectModules } from "@karst/nf-transform";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { admittedNativeClientInput } from "../../authoring/src/client-revision-core";
import { deriveProject, normalizeOptionsForDerive } from "../../authoring/src/project-derive";
import { encodeAcceptedServerArtifact, type VersionArtifact } from "@karst/app-host/publication";

import {
  prepareFinalBoundProjectPublicationV2,
  projectBrowserShellRuntimeArtifact,
  projectServingContractArtifact,
  publicationAt,
  retainedProjectPublicationFromAcceptedRevision,
  type BoundProjectPublication,
} from "../src/publication-store.js";
import {
  projectPublicationHttpEntries,
  projectPublishedFileBytes,
} from "../src/publication-reader.js";
import {
  canonicalPublicationJson,
  snapshotCanonicalPublicationJson,
  frozenPublicationJsonSnapshot,
  sameCanonicalPublicationValue,
  projectPublicationDigestOf,
  ownProjectPublicationReceipt,
} from "../src/publication-receipt.js";

import { productionHostServingArtifact } from "../src/production-host-activation.js";
import { nativeModuleFields } from "../../app-host/test/fixtures/native-module.js";
import { ownDeliveryArtifactV2 } from "../src/project-authoring-host.js";
import {
  servingContractBlocks,
  servingContractDescriptors,
  encodedServingContractBlock,
} from "./fixtures/serving-contract.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const encoder = new TextEncoder();
const projectId = `npr2_b3:${"1".repeat(32)}` as const;
const acceptedRevisionId = `apr2_b3:${"2".repeat(32)}` as const;
const acceptedTransitionId = `apt3_b3:${"9".repeat(32)}` as const;
const rosterId = `b3:${"a".repeat(32)}` as const;
const sourceManifestId = `sm1_b3:${"3".repeat(32)}` as const;
const projectAssetManifestId = `pam1_b3:${"4".repeat(32)}` as const;
const head = Object.freeze({
  sessionId: "final-publication-store",
  walEpoch: "epoch",
  seq: 0,
  projectId,
});

afterEach(() => {
  vi.restoreAllMocks();
});

const png = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwADhQGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);
/** The publication's one project asset, served at `project-assets/logo.png`. */
const savedAssets = Object.freeze([
  Object.freeze({
    path: "public/logo.png",
    contentId: projectAssetContentIdV1(png),
    byteLength: png.byteLength,
    mimeType: "image/png" as const,
    bytes: png,
  }),
]);
/**
 * The assets history loads with a revision. A served project asset is no serving piece: restore
 * reads its bytes from here, as history holds them once, in the asset's own object.
 */
function loadedAssets(assets: readonly (typeof savedAssets)[number][] = savedAssets) {
  return { assets: { revision: 1, assets }, assetRefs: assets };
}

/** A project asset's published file: its bytes are the asset's, so it is never a serving piece. */
function isProjectAssetFile(file: { readonly role: string; readonly storageKey: string }) {
  return file.role === "browser-asset" && file.storageKey.startsWith("project-assets/");
}

function moduleOf(source: string) {
  const bytes = encoder.encode(source);
  const hash = hashCanonicalId("b3:", bytes) as `b3:${string}`;
  return Object.freeze({ bytes, hash, url: clientModuleUrl(hash), map: new Uint8Array() });
}

function debugModule(source: string, code = "export default () => 'accepted';\n") {
  const sourceBytes = encoder.encode(source);
  const sourceHash = hashCanonicalId("b3:", sourceBytes) as `b3:${string}`;
  const sourcePath = `./sources/${sourceHash.replace(":", "-")}/src/App%20with%20space.tsx`;
  const map = encoder.encode(
    JSON.stringify({ version: 3, sources: [sourcePath], names: [], mappings: "AAAA" }),
  );
  const mapHash = hashCanonicalId("b3:", map) as `b3:${string}`;
  const mapPath = `./debug/p-${encodeURIComponent(".")}/${mapHash.replace(":", "-")}.map`;
  return {
    ...moduleOf(`${code}\n//# sourceMappingURL=${mapPath}\n`),
    map,
    debugArtifacts: [
      {
        kind: "source" as const,
        url: `/m/debug/p-${encodeURIComponent(".")}/${sourcePath.slice(2)}`,
        hash: sourceHash,
        bytes: sourceBytes,
      },
      { kind: "source-map" as const, url: `/m/${mapPath.slice(2)}`, hash: mapHash, bytes: map },
    ],
  };
}

async function finalPublication(
  source = "export default () => 'accepted';\n",
  withDebug = false,
  supply: (module: EmittedModule) => EmittedModule = (module) => module,
  attachmentSupport?: ReadonlyMap<string, unknown>,
  nativeSolidDataOperations?: Uint8Array,
  runtimeTracking?: false,
  reactiveJournal?: true,
  serverFields: Partial<VersionArtifact> = {},
  classScopes: readonly string[] = [],
  environmentFollowsInPlace = false,
) {
  const cold = supply(withDebug ? debugModule(source) : moduleOf(source));
  const library = { ...moduleOf("export const runtime = true;\n"), exports: ["runtime"] };
  const server: VersionArtifact = Object.freeze({
    v: `b3:${"5".repeat(32)}`,
    tenantId: "tenant",
    emitterAbi: "test-emitter-v1",
    routes: Object.freeze([]),
    residue: Object.freeze([]),
    nfProto: new Uint8Array([1, 2, 3]),
    ...(nativeSolidDataOperations === undefined ? {} : { nativeSolidDataOperations }),
    ...serverFields,
  });
  const serverBytes = encodeAcceptedServerArtifact(server);
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head,
    acceptedRevisionId,
    acceptedTransitionId,
    rosterId,
  });
  const applicationPlan = currentClientApplicationPlanV1({
    revision: 1,
    sourceTarget,
    imageId: asReleaseImageId(cold.hash),
    predecessorImageId: null,
    bindings: [],
    renames: [],
    disposals: [],
  });
  const signalPlan = emptyRuntimeSignalPlanV1(sourceTarget, asReleaseImageId(cold.hash), null);
  return prepareFinalBoundProjectPublicationV2({
    occurrence: {
      head,
      acceptedRevisionId,
      acceptedTransitionId,
      rosterId,
      sourceManifestId,
      projectAssetManifestId,
      normalizedProjectRevisionId: projectId,
    },
    sourceTarget,
    applicationPlan,
    signalPlan,
    removedSlots: [],
    client: {
      compilerExecutionId: hashCanonicalId("b3:", cold.bytes),
      claimManifest: clientRevisionClaimManifestV2({
        preaccept: clientRevisionClaimManifestV1({
          artifactAuthorityId: hashCanonicalId("b3:", cold.bytes),
          entry: "src/app.tsx#default",
          entryPath: "src/app.tsx",
          metadataRoot: null,
        }),
        sourceTarget,
        applicationPlan,
      }),
      cold,
      deltas: withDebug
        ? new Map([
            ["src/app.tsx#default", supply(debugModule(source, "export const delta = true;\n"))],
          ])
        : new Map(),
      library,
      dynamicModules: withDebug
        ? [supply(debugModule(source, "export const dynamic = true;\n"))]
        : [],
      ecosystemTouched: [],
      environmentNames: [],
      authoredImportTables: [{ importer: "src/app.tsx", entries: [] }],
      projectNamespaces: [],
      classScopes,
      environmentFollowsInPlace,
      entry: "src/app.tsx#default",
      entryPath: "src/app.tsx",
      sourceModules: [{ path: "src/app.tsx", moduleId: `b3:${"6".repeat(32)}` }],
      ...(attachmentSupport === undefined ? {} : { attachmentSupport }),
      ...(runtimeTracking === undefined ? {} : { runtimeTracking }),
    } as never,
    ...(reactiveJournal === undefined ? {} : { reactiveJournal }),
    serverArtifact: {
      id: hashCanonicalId("b3:", serverBytes) as `b3:${string}`,
      bytes: serverBytes,
    },
    facts: {
      source: { manifest: { manifestId: sourceManifestId } },
      assets: {
        manifest: { manifestId: projectAssetManifestId },
        saved: savedAssets,
      },
      normalized: { revision: { normalizedProjectRevisionId: projectId } },
    } as never,
    style: null,
    selectedCssEntries: [],
    styleAuthority: { revision: 2, authorityId: `b3:${"7".repeat(32)}` },
    runtimeInputs: {
      installedGraphIdentity: `b3:${"8".repeat(32)}`,
      library,
      browserShell: {
        indexHtml: "<!doctype html><main id=host-root></main>",
        shellJs: "export const shell = true;\n",
        bootGuardJs: "export {};\n",
        shellCss: "#host-root{display:block}\n",
      },
    },
  });
}

/** The delivery intent names each server piece, as the materializer records it. */
function serverPieceIdsOf(publication: BoundProjectPublication): `b3:${string}`[] {
  return publication.material.files
    .filter((file) => file.role === "server-piece")
    .map((file) => file.digest as `b3:${string}`)
    .sort();
}

function revisionOf(publication: BoundProjectPublication): Record<string, unknown> {
  return JSON.parse(
    publication.material.files.find((file) => file.storageKey === "assets/client-revision.json")!
      .content,
  ) as Record<string, unknown>;
}

describe("canonical publication equality", () => {
  it("orders keys by code unit and writes undefined as the JSON join did", () => {
    expect(
      canonicalPublicationJson({ b: [1, undefined, null, { z: 1, Z: 2 }], a: undefined, "": "e" }),
    ).toBe('{"":"e","a":undefined,"b":[1,,null,{"Z":2,"z":1}]}');
  });

  it("detaches a deeply frozen value once and digests its snapshot once", async () => {
    const frozen = Object.freeze({ b: Object.freeze([1, Object.freeze({ c: "x" })]), a: "y" });
    const snapshot = frozenPublicationJsonSnapshot(frozen);
    expect(frozenPublicationJsonSnapshot(frozen)).toBe(snapshot);
    expect(snapshot.json).toBe(canonicalPublicationJson(frozen));
    const digest = await projectPublicationDigestOf(snapshot.value);
    expect(digest).toBe(await projectPublicationDigestOf(JSON.parse(snapshot.json)));
    expect(await projectPublicationDigestOf(snapshot.value)).toBe(digest);
    // A value with any mutable member is detached again on every call.
    const shallow = Object.freeze({ nested: { value: 1 } });
    const first = frozenPublicationJsonSnapshot(shallow);
    expect(frozenPublicationJsonSnapshot(shallow)).not.toBe(first);
    shallow.nested.value = 2;
    expect(frozenPublicationJsonSnapshot(shallow).json).toBe('{"nested":{"value":2}}');
    expect(first.json).toBe('{"nested":{"value":1}}');
    let reads = 0;
    const accessor = Object.freeze(
      Object.defineProperty({}, "n", { enumerable: true, get: () => ++reads }),
    );
    expect(frozenPublicationJsonSnapshot(accessor).json).not.toBe(
      frozenPublicationJsonSnapshot(accessor).json,
    );
  });
  it("retains canonical text only for detached, deeply frozen snapshots", () => {
    const input = { z: [{ text: "雪\u0000\ud800", n: -0 }], a: { "2": true, "10": null } };
    const expected = canonicalPublicationJson(input);
    const snapshot = snapshotCanonicalPublicationJson(input);
    expect(snapshot.json).toBe(expected);
    expect(snapshot.value).toEqual(JSON.parse(expected));
    expect(snapshotCanonicalPublicationJson(snapshot.value)).toBe(snapshot);
    expect(canonicalPublicationJson({ checkpoint: snapshot.value })).toBe(
      `{"checkpoint":${expected}}`,
    );
    const assertFrozen = (value: unknown): void => {
      if (value === null || typeof value !== "object") return;
      expect(Object.isFrozen(value)).toBe(true);
      for (const child of Object.values(value)) assertFrozen(child);
    };
    assertFrozen(snapshot.value);
    input.z[0]!.text = "changed";
    expect(canonicalPublicationJson(snapshot.value)).toBe(expected);
    expect(canonicalPublicationJson(input)).not.toBe(expected);

    const shallow = Object.freeze({ nested: { value: 1 } });
    const before = snapshotCanonicalPublicationJson(shallow);
    shallow.nested.value = 2;
    expect(canonicalPublicationJson(shallow)).toBe('{"nested":{"value":2}}');
    expect(snapshotCanonicalPublicationJson(shallow).json).not.toBe(before.json);
    expect(canonicalPublicationJson(before.value)).toBe('{"nested":{"value":1}}');
    expect(() => snapshotCanonicalPublicationJson({ invalid: undefined })).toThrow();
  });

  it("agrees with canonical JSON equality without building it", () => {
    const bytes = Uint8Array.of(1, 2, 3);
    const pairs: ReadonlyArray<readonly [unknown, unknown]> = [
      [
        { a: 1, b: [1, "x", null] },
        { b: [1, "x", null], a: 1 },
      ],
      [{ a: 1 }, { a: 1, b: 2 }],
      [{ a: [1, 2] }, { a: [2, 1] }],
      [bytes, Uint8Array.of(1, 2, 3)],
      [bytes, Uint8Array.of(1, 2, 4)],
      [bytes, Uint8Array.of(1, 2)],
      [bytes, { 0: 1, 1: 2, 2: 3 }],
      [[1, 2], { 0: 1, 1: 2 }],
      [{ a: undefined }, { a: undefined }],
      [{ a: undefined }, {}],
      [{ a: undefined }, { b: undefined }],
      [{ a: 1 }, Object.defineProperty({ b: 1 }, "a", { value: 1 })],
      [{ a: 1 }, Object.assign(Object.create({ a: 1 }), { b: 1 })],
      [
        JSON.parse('{"__proto__":1,"propertyIsEnumerable":2}'),
        JSON.parse('{"propertyIsEnumerable":2,"__proto__":1}'),
      ],
      [Number.NaN, null],
      ["1", 1],
      [
        { nested: { deep: [bytes, { k: "v" }] } },
        { nested: { deep: [Uint8Array.of(1, 2, 3), { k: "v" }] } },
      ],
      [
        { nested: { deep: [bytes, { k: "v" }] } },
        { nested: { deep: [Uint8Array.of(1, 2, 3), { k: "w" }] } },
      ],
    ];
    for (const [left, right] of pairs) {
      expect(sameCanonicalPublicationValue(left, right), JSON.stringify([left, right])).toBe(
        canonicalPublicationJson(left) === canonicalPublicationJson(right),
      );
    }
  });
});

describe("owned publication receipts", () => {
  it("admits a fixed-core library with an empty authored roster and refuses partial identities", async () => {
    const original = (await finalPublication()).receipt;
    const hash = `b3:${"e".repeat(32)}` as const;
    const compilerInputs = {
      ...original.compilerInputs,
      sortedRequestedSpecifiers: [],
      ecosystemCandidateDigest: hash,
      ecosystemModuleHash: hash,
      ecosystemModuleUrl: `/m/${hash.replace(":", "-")}.js`,
    };
    expect(ownProjectPublicationReceipt({ ...original, compilerInputs }).compilerInputs).toEqual(
      compilerInputs,
    );
    for (const field of [
      "ecosystemCandidateDigest",
      "ecosystemModuleHash",
      "ecosystemModuleUrl",
    ] as const) {
      expect(() =>
        ownProjectPublicationReceipt({
          ...original,
          compilerInputs: { ...compilerInputs, [field]: null },
        }),
      ).toThrow("ecosystem identity is incomplete");
    }
    expect(() =>
      ownProjectPublicationReceipt({
        ...original,
        compilerInputs: {
          ...compilerInputs,
          sortedRequestedSpecifiers: ["lib"],
          ecosystemCandidateDigest: null,
          ecosystemModuleHash: null,
          ecosystemModuleUrl: null,
        },
      }),
    ).toThrow("ecosystem identity is incomplete");
  });

  it("owns detached receipts once while preserving their exact canonical bytes", async () => {
    const original = (await finalPublication()).receipt;
    const bytes = encoder.encode(canonicalPublicationJson(original));
    const foreign = JSON.parse(new TextDecoder().decode(bytes));
    const owned = ownProjectPublicationReceipt(foreign);
    expect(owned).not.toBe(foreign);
    expect(ownProjectPublicationReceipt(owned)).toBe(owned);
    expect(encoder.encode(canonicalPublicationJson(owned))).toEqual(bytes);
    expect(Object.isFrozen(owned.artifactDigests)).toBe(true);
    expect(Object.isFrozen(owned.artifactDigests[0])).toBe(true);

    foreign.artifactDigests[0].digest = `b3:${"f".repeat(32)}`;
    expect(encoder.encode(canonicalPublicationJson(owned))).toEqual(bytes);
  });

  it("validates captured foreign scalar and array values before issuing immutable ownership", async () => {
    const original = (await finalPublication()).receipt;
    for (const [path, key] of [
      ["acceptedHead", "sessionId"],
      ["acceptedHead", "walEpoch"],
      ["acceptedHead", "seq"],
      ["acceptedHead", "projectId"],
      [null, "acceptedRevisionId"],
      [null, "projectId"],
      ["compilerInputs", "installedGraphIdentity"],
      ["compilerInputs", "ecosystemCandidateDigest"],
      ["compilerInputs", "ecosystemModuleHash"],
      ["compilerInputs", "ecosystemModuleUrl"],
      ["stylesheetGraph", "compileInputId"],
      ["sourceOnly", "server"],
      ["sourceOnly", "schema"],
      ["stylesheetGraph", "selectedEntries"],
      ["compilerInputs", "sortedRequestedSpecifiers"],
      [null, "artifactDigests"],
    ] as const) {
      const foreign = JSON.parse(canonicalPublicationJson(original));
      const target = path === null ? foreign : foreign[path];
      const initial = target[key];
      let reads = 0;
      Object.defineProperty(target, key, {
        enumerable: true,
        get: () => (++reads === 1 ? initial : { mutable: true }),
      });
      const owned = ownProjectPublicationReceipt(foreign);
      expect(reads, `${path}.${key}`).toBe(1);
      expect(canonicalPublicationJson(owned)).toBe(canonicalPublicationJson(original));
    }
    const foreign = JSON.parse(canonicalPublicationJson(original));
    let reads = 0;
    const entries = ["src/App.css"];
    Object.defineProperty(entries, "0", {
      enumerable: true,
      get: () => (++reads === 1 ? "src/App.css" : { mutable: true }),
    });
    foreign.stylesheetGraph.selectedEntries = entries;
    const owned = ownProjectPublicationReceipt(foreign);
    expect(reads).toBe(1);
    expect(owned.stylesheetGraph.selectedEntries).toEqual(["src/App.css"]);
    expect(Object.isFrozen(owned.stylesheetGraph.selectedEntries)).toBe(true);
  });
});

describe("final project publication", () => {
  it("reads one certified shared source descriptor once across cold, delta and dynamic modules", async () => {
    const source = "// shared certified source\r\n";
    const descriptor = debugModule(source).debugArtifacts[0]!;
    let reads = 0;
    const shared = Object.freeze({
      ...descriptor,
      get bytes() {
        reads++;
        return Uint8Array.from(descriptor.bytes);
      },
    });
    const supplied = new WeakSet<object>();
    vi.spyOn(projectSession, "isAuthenticClientEmittedModuleV1").mockImplementation((module) =>
      supplied.has(module),
    );
    const publication = await finalPublication(source, true, (module) => {
      const owned = Object.freeze({
        ...module,
        debugArtifacts: Object.freeze([shared, module.debugArtifacts![1]!]),
      });
      supplied.add(owned);
      return owned;
    });
    expect(reads).toBe(1);
    expect(
      publication.material.files.filter(
        (file) => file.role === "client-debug" && file.servedPath.includes("/sources/"),
      ),
    ).toHaveLength(1);
  });

  it("reuses unchanged checkpoint parts and their serving pieces across successors", async () => {
    const first = await finalPublication();
    const second = await finalPublication("export default () => 'changed';\n");
    const parts = first.material.files.filter((file) => file.role === "checkpoint-part");
    expect(parts.length).toBeGreaterThan(3);
    const shared = second.material.files.filter(
      (file) =>
        file.role === "checkpoint-part" && parts.some((prior) => prior.digest === file.digest),
    );
    // The style authority and artifact.
    expect(shared.length).toBeGreaterThan(1);
    for (const file of shared)
      expect(file).toBe(parts.find((prior) => prior.digest === file.digest));
    const servingOf = async (publication: BoundProjectPublication) =>
      projectServingContractArtifact(
        {
          publication,
          projectId,
          clientArtifactId: publication.receipt.clientImageId,
          serverArtifactId: publication.material.files.find(
            (file) => file.role === "server-artifact",
          )!.digest,
          browserShellRuntimeId: (await projectBrowserShellRuntimeArtifact(publication)).contentId,
          styleArtifactId: null,
        },
        new Set(),
      );
    const firstServing = await servingOf(first);
    expect(
      parts.every((part) => firstServing.pieces.some((piece) => piece.id === part.digest)),
    ).toBe(true);
    expect(first.receipt.artifactDigests).toEqual(
      first.material.files
        .filter((file) => file.role !== "checkpoint-part")
        .map(({ storageKey, digest }) => ({ storageKey, digest })),
    );
    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    const previousSink = global.__karstWorkSinkV1;
    global.__karstWorkSinkV1 = {
      count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => {},
      mark: () => {},
    };
    try {
      const secondServing = await servingOf(second);
      const newFiles = second.material.files.filter((file) => !first.material.files.includes(file));
      // A project asset's file (public/logo.png) is no piece: history holds its bytes once, in
      // the asset's own object, so it is neither encoded nor hashed here.
      const assetFiles = newFiles.filter(isProjectAssetFile);
      expect(assetFiles).toHaveLength(1);
      for (const file of assetFiles)
        expect(secondServing.pieces.some((piece) => piece.id === file.digest)).toBe(false);
      // Every other new file becomes a piece once: from the array its text was hashed from, or
      // encoded.
      expect(
        (counts.get("project-service.publication-piece.encode.bytes") ?? 0) +
          (counts.get("project-service.publication-piece.hashed-bytes-reused") ?? 0),
      ).toBe(
        newFiles
          .filter((file) => !isProjectAssetFile(file))
          .reduce((sum, file) => sum + projectPublishedFileBytes(file).byteLength, 0),
      );
      for (const file of shared)
        expect(secondServing.pieces.find((piece) => piece.id === file.digest)?.bytes).toBe(
          firstServing.pieces.find((piece) => piece.id === file.digest)?.bytes,
        );
      const firstBlocks = servingContractBlocks(firstServing);
      const secondBlocks = servingContractBlocks(secondServing);
      const retainedBlocks = secondBlocks.filter((block) =>
        firstBlocks.some((prior) => prior.id === block.id),
      );
      expect(retainedBlocks.length).toBeGreaterThan(0);
      expect(
        secondBlocks.some((block) => !firstBlocks.some((prior) => prior.id === block.id)),
      ).toBe(true);
      for (const block of retainedBlocks)
        expect(block.bytes).toBe(firstBlocks.find((prior) => prior.id === block.id)!.bytes);
      for (const piece of secondServing.pieces)
        expect(ownDeliveryArtifactV2(piece).bytes).toBe(piece.bytes);
      counts.clear();
      await servingOf(second);
      expect(counts.get("project-service.publication-piece.encode.bytes") ?? 0).toBe(0);
    } finally {
      if (previousSink === undefined) delete global.__karstWorkSinkV1;
      else global.__karstWorkSinkV1 = previousSink;
    }
    expect(first.checkpoint.applicationPlan).toEqual({ partId: expect.stringMatching(/^b3:/) });
  });

  // Sidecars arrive as history loaded them: history hashes each against its id on that load
  // (accepted-project-history.contract.test.ts, "delivery artifact bytes no longer hash"), so this
  // reader checks their presence and lengths, not their hashes.
  it("restores descriptor-only debug artifacts from the accepted sidecars and refuses incomplete ones", async () => {
    const publication = await finalPublication("// accepted source snapshot\n", true);
    const browser = await projectBrowserShellRuntimeArtifact(publication);
    const server = publication.material.files.find((file) => file.role === "server-artifact")!;
    const debug = publication.material.files.filter((file) => file.role === "client-debug");
    const debugArtifactIds = debug.map((file) => file.digest).sort();
    const assetFile = publication.material.files.find(isProjectAssetFile)!;
    expect(assetFile.storageKey).toBe("project-assets/logo.png");
    const contract = {
      publication,
      projectId,
      clientArtifactId: publication.receipt.clientImageId,
      serverArtifactId: server.digest,
      browserShellRuntimeId: browser.contentId,
      styleArtifactId: null,
    };
    const serving = await projectServingContractArtifact(contract, new Set(debugArtifactIds));
    const descriptors = servingContractDescriptors(serving).filter(
      (file) => file.role === "client-debug",
    );
    expect(descriptors).toHaveLength(2);
    expect(descriptors.every((file: object) => !Object.hasOwn(file, "content"))).toBe(true);
    const intent = projectDeliveryIntentV4({
      revision: 4,
      head,
      sourceManifestId,
      projectAssetManifestId,
      sourceTarget: publication.checkpoint.sourceTarget as never,
      content: { kind: "install-required", expectedWorkspaceRevision: null },
      normalizedProjectRevisionId: projectId,
      clientArtifactId: contract.clientArtifactId,
      serverArtifactId: server.digest,
      browserShellRuntimeId: browser.contentId,
      servingContractId: serving.contentId,
      debugArtifactIds,
      serverPieceIds: serverPieceIdsOf(publication),
    });
    const sidecars = [
      { kind: "artifact" as const, id: serving.contentId, bytes: serving.publication.bytes },
      ...serving.pieces.map((piece) => ({ kind: "artifact" as const, ...piece })),
      ...debug.map((file) => ({
        kind: "artifact" as const,
        id: file.digest,
        bytes: projectPublishedFileBytes(file),
      })),
    ];
    const loaded = (artifacts = sidecars, assets = loadedAssets()) =>
      ({
        value: { acceptedRevisionId, deliveryIntentId: intent.intentId },
        material: { deliveryIntent: intent, sidecars: artifacts, ...assets },
      }) as never;
    await expect(
      retainedProjectPublicationFromAcceptedRevision({ loaded: loaded(), intent }),
    ).resolves.toBe(publication);
    await expect(
      retainedProjectPublicationFromAcceptedRevision({
        loaded: loaded(sidecars.slice(0, -1)),
        intent,
      }),
    ).rejects.toThrow(/retained debug artifact is missing/);
    // A fresh module reconstructs descriptors solely from durable bytes.
    vi.resetModules();
    const restart = await import("../src/publication-store.js");
    const restored = await restart.retainedProjectPublicationFromAcceptedRevision({
      loaded: loaded(),
      intent,
    });
    expect(restored).not.toBe(publication);
    expect(restored.material.files.filter((file) => file.role === "client-debug")).toEqual(debug);
    expect(restored.receipt.clientImageId).toBe(publication.receipt.clientImageId);
    // The served asset's bytes come from the loaded assets, not from a sidecar.
    expect(serving.pieces.some((piece) => piece.id === assetFile.digest)).toBe(false);
    expect(restored.material.files.find(isProjectAssetFile)).toEqual(assetFile);
    expect(canonicalPublicationJson(restored)).toBe(canonicalPublicationJson(publication));
    // Without that asset among the loaded assets, restore refuses rather than serve without it.
    vi.resetModules();
    const assetless = await import("../src/publication-store.js");
    await expect(
      assetless.retainedProjectPublicationFromAcceptedRevision({
        loaded: loaded(sidecars, loadedAssets([])),
        intent,
      }),
    ).rejects.toThrow(`publication content ${assetFile.digest} is missing`);
    // No retained producer cache is needed to derive the same block and contract identities.
    const rebuilt = await restart.projectServingContractArtifact(
      { ...contract, publication: restored },
      new Set(debugArtifactIds),
    );
    expect(rebuilt.contentId).toBe(serving.contentId);
    expect(rebuilt.publication.bytes).toEqual(serving.publication.bytes);
    expect(servingContractBlocks(rebuilt).map(({ id }) => id)).toEqual(
      servingContractBlocks(serving).map(({ id }) => id),
    );
  });

  it("refuses missing and noncanonical descriptor closures before archive-free recovery", async () => {
    const publication = await finalPublication("// descriptor closure\n", true);
    const browser = await projectBrowserShellRuntimeArtifact(publication);
    const server = publication.material.files.find((file) => file.role === "server-artifact")!;
    const serving = await projectServingContractArtifact(
      {
        publication,
        projectId,
        clientArtifactId: publication.receipt.clientImageId,
        serverArtifactId: server.digest,
        browserShellRuntimeId: browser.contentId,
        styleArtifactId: null,
      },
      new Set(),
    );
    const blocks = servingContractBlocks(serving);
    expect(blocks.length).toBeGreaterThan(1);
    const original = JSON.parse(new TextDecoder().decode(serving.publication.bytes));
    expect(original.kind).toBe("project-serving-contract-v7");
    expect(original.value.publication.receipt).not.toHaveProperty("artifactDigests");
    const makeIntent = (servingContractId: string) =>
      projectDeliveryIntentV4({
        revision: 4,
        head,
        sourceManifestId,
        projectAssetManifestId,
        sourceTarget: publication.checkpoint.sourceTarget as never,
        content: { kind: "install-required", expectedWorkspaceRevision: null },
        normalizedProjectRevisionId: projectId,
        clientArtifactId: publication.receipt.clientImageId,
        serverArtifactId: server.digest,
        browserShellRuntimeId: browser.contentId,
        servingContractId,
        debugArtifactIds: publication.material.files
          .filter((file) => file.role === "client-debug")
          .map((file) => file.digest)
          .sort(),
        serverPieceIds: serverPieceIdsOf(publication),
      });
    vi.resetModules();
    const cold = await import("../src/publication-store.js");
    const read = (
      envelope: typeof original,
      pieces: readonly { id: string; bytes: Uint8Array }[],
    ) => {
      const bytes = encoder.encode(canonicalPublicationJson(envelope));
      const id = hashCanonicalId("b3:", bytes);
      const intent = makeIntent(id);
      return cold.retainedProjectPublicationFromAcceptedRevision({
        intent,
        loaded: {
          value: { acceptedRevisionId, deliveryIntentId: intent.intentId },
          material: {
            deliveryIntent: intent,
            sidecars: [
              { kind: "artifact", id, bytes },
              ...pieces.map((piece) => ({ kind: "artifact", ...piece })),
            ],
            ...loadedAssets(),
          },
        } as never,
      });
    };
    await expect(
      read(
        original,
        serving.pieces.filter((piece) => piece.id !== blocks[0]!.id),
      ),
    ).rejects.toThrow(/descriptor block is missing/);
    // A block's bytes are not hashed here: history refuses a sidecar whose bytes no longer hash
    // to its id when it loads it, before this reader runs.
    for (const change of [
      (ids: string[]) => ids.reverse(),
      (ids: string[]) => ids.splice(1, 0, ids[0]!),
    ]) {
      const envelope = structuredClone(original);
      change(envelope.value.publication.material.descriptorBlockIds);
      await expect(read(envelope, serving.pieces)).rejects.toThrow(/prefix or order/);
    }
    const mutations = [
      {
        name: "prefix",
        apply: (block: (typeof blocks)[number]["block"]) => {
          block.value.files[0] = {
            ...block.value.files[0]!,
            digest: `b3:${(block.value.prefix === 255 ? "0" : "f").repeat(32)}` as never,
          };
        },
        pattern: /differs from its block prefix/,
      },
      {
        name: "within-block order",
        apply: (block: (typeof blocks)[number]["block"]) => {
          const first = block.value.files[0]!;
          block.value.files = [{ ...first, storageKey: `${first.storageKey}.later` }, first];
        },
        pattern: /unique and sorted/,
      },
      {
        name: "duplicate within block",
        apply: (block: (typeof blocks)[number]["block"]) => {
          block.value.files = [block.value.files[0]!, block.value.files[0]!];
        },
        pattern: /unique and sorted/,
      },
      {
        name: "duplicate across blocks",
        apply: (block: (typeof blocks)[number]["block"]) => {
          block.value.files = [
            { ...block.value.files[0]!, storageKey: blocks[1]!.block.value.files[0]!.storageKey },
          ];
        },
        pattern: /unique and sorted/,
      },
      {
        name: "extra descriptor",
        apply: (block: (typeof blocks)[number]["block"]) => {
          block.value.files.push({ ...block.value.files[0]!, storageKey: "z-extra-file" });
        },
        // Which check fires first depends on which file sorts first in the block.
        pattern: /client debug route|served paths must be unique/,
      },
    ];
    for (const mutation of mutations) {
      const envelope = structuredClone(original);
      const block = structuredClone(blocks[0]!.block);
      mutation.apply(block);
      const bytes = encoder.encode(encodedServingContractBlock(block));
      const id = hashCanonicalId("b3:", bytes);
      envelope.value.publication.material.descriptorBlockIds[0] = id;
      await expect(
        read(
          envelope,
          serving.pieces.map((piece) => (piece.id === blocks[0]!.id ? { id, bytes } : piece)),
        ),
        mutation.name,
      ).rejects.toThrow(mutation.pattern);
    }
    // A served path that follows from its storage key has one spelling: null.
    {
      const at = blocks.findIndex(({ block }) =>
        block.value.files.some((file) => file.servedPath === `/${file.storageKey}`),
      );
      expect(at).toBeGreaterThanOrEqual(0);
      const stored = JSON.parse(new TextDecoder().decode(blocks[at]!.bytes));
      const rowCases: [(row: unknown[]) => unknown, RegExp][] = [
        [
          (row) => [...row.slice(0, 1), `/${row[0] as string}`, ...row.slice(2)],
          /served path is not canonical/,
        ],
        [(row) => [...row.slice(0, 1), 7, ...row.slice(2)], /served path is not canonical/],
        [(row) => row.slice(0, 5), /is not a row/],
        [(row) => Object.fromEntries(row.map((value, index) => [index, value])), /is not a row/],
      ];
      for (const [change, pattern] of rowCases) {
        const changed = structuredClone(stored);
        const index = changed.value.files.findIndex((file: unknown[]) => file[1] === null);
        changed.value.files[index] = change(changed.value.files[index]);
        const bytes = encoder.encode(canonicalPublicationJson(changed));
        const id = hashCanonicalId("b3:", bytes);
        const envelope = structuredClone(original);
        envelope.value.publication.material.descriptorBlockIds[at] = id;
        await expect(
          read(
            envelope,
            serving.pieces.map((piece) => (piece.id === blocks[at]!.id ? { id, bytes } : piece)),
          ),
          String(pattern),
        ).rejects.toThrow(pattern);
      }
    }
    // The receipt digests are not re-derived from history sidecars: their writer derived them,
    // and history refuses a sidecar whose bytes changed.
    // No publication store or archive exists. Every byte is recovered from these exact sidecars.
    const restored = await read(original, serving.pieces);
    expect(canonicalPublicationJson(restored)).toBe(canonicalPublicationJson(publication));
  });

  /** A publication with the accepted history answer that carries its serving contract. */
  const retainedFixture = async (source: string) => {
    const publication = await finalPublication(source);
    const browser = await projectBrowserShellRuntimeArtifact(publication);
    const server = publication.material.files.find((file) => file.role === "server-artifact")!;
    const serving = await projectServingContractArtifact(
      {
        publication,
        projectId,
        clientArtifactId: publication.receipt.clientImageId,
        serverArtifactId: server.digest,
        browserShellRuntimeId: browser.contentId,
        styleArtifactId: null,
      },
      new Set(),
    );
    const intent = projectDeliveryIntentV4({
      revision: 4,
      head,
      sourceManifestId,
      projectAssetManifestId,
      sourceTarget: publication.checkpoint.sourceTarget as never,
      content: { kind: "install-required", expectedWorkspaceRevision: null },
      normalizedProjectRevisionId: projectId,
      clientArtifactId: publication.receipt.clientImageId,
      serverArtifactId: server.digest,
      browserShellRuntimeId: browser.contentId,
      servingContractId: serving.contentId,
      debugArtifactIds: [],
      serverPieceIds: serverPieceIdsOf(publication),
    });
    const acceptedRecordId = `aprr3_b3:${"9".repeat(32)}` as const;
    const selector = Object.freeze({ head, acceptedRevisionId, acceptedRecordId });
    const loaded = (value: object = {}) => ({
      kind: "loaded",
      value: {
        acceptedRevisionId,
        acceptedRecordId,
        head,
        deliveryIntentId: intent.intentId,
        ...value,
      },
      material: {
        deliveryIntent: intent,
        sidecars: [
          { kind: "artifact", id: serving.contentId, bytes: serving.publication.bytes },
          ...serving.pieces.map((piece) => ({ kind: "artifact", ...piece })),
        ],
        ...loadedAssets(),
      },
    });
    const history = (answer: object) =>
      ({ loadAcceptedRevision: vi.fn(async () => answer) }) as never;
    return { publication, selector, acceptedRecordId, loaded, history };
  };

  it("builds the exact selected publication from accepted history and refuses any other revision", async () => {
    const { publication, selector, acceptedRecordId, loaded, history } = await retainedFixture(
      "// restored predecessor\n",
    );

    // A recorded revision whose history answers another head or record, or holds, yields nothing.
    for (const answer of [
      loaded({ head: { ...head, seq: 1 } }),
      loaded({ acceptedRecordId: `aprr3_b3:${"a".repeat(32)}` }),
      { kind: "held", diagnostics: [{ code: "KST_PROJECT_HOST_OPERATION_FAILED" }] },
    ]) {
      await expect(publicationAt(history(answer), selector)).rejects.toThrow(/accepted history/);
    }

    // History material is still refused under a selector its immutable receipt does not name.
    const other = `apr2_b3:${"b".repeat(32)}` as const;
    await expect(
      publicationAt(history(loaded({ acceptedRevisionId: other })), {
        ...selector,
        acceptedRevisionId: other,
      }),
    ).rejects.toThrow(/another accepted revision/);

    const exactHistory = history(loaded());
    const built = await publicationAt(exactHistory, selector);
    expect(
      (exactHistory as { loadAcceptedRevision: ReturnType<typeof vi.fn> }).loadAcceptedRevision,
    ).toHaveBeenCalledWith({ acceptedRevisionId, acceptedRecordId });
    expect(built.receipt.versionId).toBe(publication.receipt.versionId);
    expect(canonicalPublicationJson(built)).toBe(canonicalPublicationJson(publication));
  });

  it("carries the image's attachment support tables in slot order only when the client has them", async () => {
    const table = (host: number) => ({ revision: 2, anchors: [], hosts: [{ host, bindings: [] }] });
    const plain = await finalPublication();
    expect(Object.hasOwn(revisionOf(plain), "attachmentSupport")).toBe(false);
    const hooked = await finalPublication(
      undefined,
      false,
      undefined,
      new Map([
        ["src/b.tsx#B", table(1)],
        ["src/a.tsx#A", table(0)],
      ]),
    );
    expect(revisionOf(hooked).attachmentSupport).toEqual([
      { slot: "src/a.tsx#A", table: table(0) },
      { slot: "src/b.tsx#B", table: table(1) },
    ]);
  });

  it.each([
    {
      field: "runtimeTracking",
      value: false,
      build: () => finalPublication(undefined, false, undefined, undefined, undefined, false),
    },
    {
      field: "reactiveJournal",
      value: true,
      build: () =>
        finalPublication(undefined, false, undefined, undefined, undefined, undefined, true),
    },
  ] as const)(
    "publishes client-revision $field only when its input sets it",
    async ({ field, value, build }) => {
      expect(Object.hasOwn(revisionOf(await finalPublication()), field)).toBe(false);
      const set = await build();
      expect(revisionOf(set)[field]).toBe(value);
    },
  );

  it("delivers a client-owned root's record routes from its image's native rows", async () => {
    const source = `import { createRouter } from "@solidjs/router";
export function Home() { return <main>Home</main>; }
export function Person() { return <p>person</p>; }
const Router = createRouter({ routes: [{ path: "/", component: Home },
  { path: "/people", children: [{ path: "/:id", component: Person, info: { record: "people" } }] }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }`;
    const sources = [{ path: "app/main.tsx", source }];
    const project = await normalizeProjectModules(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      ...normalizeOptionsForDerive(),
    });
    const derived = await deriveProject(sources, {
      routing: undefined,
      artifactPins: { programId: "records", activationId: "records" },
    });
    const input = await admittedNativeClientInput({
      project,
      projectId: "records",
      authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(project, {
        sessionId: "records",
        walEpoch: "e",
        seq: 0,
        projectId: `npr2_b3:${"a".repeat(32)}`,
      }),
      admittedServerReferences: derived.nativeServerReferences,
      nativeSolidDataProjection: derived.nativeSolidDataCompileWitness,
      nativeRouterActions: derived.nativeRouterActions,
    });
    const nativeBytes = nativeSolidDataOperationsEntryBytesOf(input.nativeSolidDataOperations!);
    expect(Object.hasOwn(revisionOf(await finalPublication()), "recordRoutes")).toBe(false);
    const routed = await finalPublication(undefined, false, undefined, undefined, nativeBytes);
    expect(revisionOf(routed).recordRoutes).toEqual([
      { collection: "people", path: "/people/:id" },
    ]);
  }, 120_000);

  it("publishes an image's class scopes, absent when empty", async () => {
    const slot = "src/app.tsx#default";
    const plain = await finalPublication(undefined, true);
    expect(Object.hasOwn(revisionOf(plain), "classScopes")).toBe(false);
    const classed = await finalPublication(
      undefined,
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {},
      [slot],
    );
    expect(revisionOf(classed).classScopes).toEqual([slot]);
  }, 120_000);

  it("publishes that the page follows the public environment in place only when the compiler proved it", async () => {
    // Absent means reload: a manifest that says nothing never updates in place.
    const unproved = await finalPublication(undefined, true);
    expect(revisionOf(unproved).revision).toBe(9);
    expect(Object.hasOwn(revisionOf(unproved), "environmentFollowsInPlace")).toBe(false);
    const proved = await finalPublication(
      undefined,
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {},
      [],
      true,
    );
    expect(revisionOf(proved).environmentFollowsInPlace).toBe(true);
  }, 120_000);

  it("publishes the image's HTTP method table for the gateway", async () => {
    const plain = await finalPublication();
    expect(projectPublicationHttpEntries(plain)).toBeUndefined();
    const module = "serverModules/app/routes/api/items.js";
    const entry = (method: "GET" | "POST") => ({
      entryId: `hte1_b3:${method.toLowerCase()}`,
      method,
      path: "/api/items/:id",
      file: "app/routes/api/items/[id].ts",
      export: method,
      binding: {
        executor: "esm" as const,
        module,
        export: method,
        version: "htb1_b3:v1",
        envelope: { name: method, effects: [] },
        capabilityImports: [],
      },
    });
    const routed = await finalPublication(
      undefined,
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        ...nativeModuleFields(
          "export function GET() { return 1; }\nexport function POST() { return 2; }",
          ["GET", "POST"],
          module,
        ),
        environmentNames: [],
        httpEntries: {
          structureVersion: "hts1_b3:structure",
          entries: [entry("GET"), entry("POST")],
        },
      },
    );
    const published = projectPublicationHttpEntries(routed)!;
    expect(published.table).toEqual({
      revision: 1,
      structureVersion: "hts1_b3:structure",
      entries: [
        { method: "GET", path: "/api/items/:id" },
        { method: "POST", path: "/api/items/:id" },
      ],
    });
    expect(published.file).toMatchObject({
      role: "http-entries",
      storageKey: "server/http-entries.json",
      servedPath: "/__karst/internal/server/http-entries.json",
    });
    // The release binds the table's bytes; the host never serves them as an asset.
    expect(routed.receipt.artifactDigests).toContainEqual({
      storageKey: published.file.storageKey,
      digest: published.file.digest,
    });
    const assets = productionHostServingArtifact(routed, "tenant").assets!.map(
      (asset) => asset.path,
    );
    expect(assets).toContain("logo.png");
    expect(assets).not.toContain(published.file.servedPath.slice(1));
  });

  it("binds the stylesheet to its canonical final route", async () => {
    const publication = await finalPublication();
    const style = publication.material.files.find(
      (file) =>
        file.storageKey ===
        `assets/style.${publication.receipt.stylesheetGraph.artifactId.slice("b3:".length)}.css`,
    )!;
    expect(style.servedPath).toBe(
      `/__karst/stylesheet/${publication.receipt.stylesheetGraph.cssDigest.slice("b3:".length)}`,
    );
  });
});
