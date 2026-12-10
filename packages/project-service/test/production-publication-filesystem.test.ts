import { ed25519Generate, formatEd25519Key, hashCanonicalId } from "@karst/crypto";
import { execFileSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import * as filesystem from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ActivationLockUnavailableError,
  type ActivationLock,
  type ProcessIdentity,
} from "@karst/os";
import { nodeActivationLock, nodeProcessIdentity } from "@karst/os/node";
import {
  prepareFinalBoundProjectPublicationV2,
  type ProjectPublicationActivationSelector,
} from "../src/publication-store.js";
import {
  main as tenantActivationPublisherCommand,
  productionPublicationLock,
} from "../src/tenant-activation-publisher-command.js";
import {
  publishProductionTenantDeployment,
  writeProductionTenantDeployment,
} from "../src/tenant-activation-publisher.js";
import { acquireProjectMutationLease } from "../src/mutation-lease.js";
import {
  bindProductionHostActivationInput,
  canonicalShapesForPublishedProject,
  createProductionHostActivationPublisher,
  productionHostServingArtifact,
  publishedEntitiesFromPublication,
  releaseServingAssets,
  retainedServingContentCount,
} from "../src/production-host-activation.js";
import {
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientModuleUrl,
  currentClientApplicationPlanV1,
  emptyRuntimeSignalPlanV1,
} from "@karst/atlas";
import {
  clientRevisionClaimManifestV1,
  clientRevisionClaimManifestV2,
  projectAssetContentIdV1,
} from "@karst/authoring/project-session";
import {
  admitPreviewArtifact,
  encodeAcceptedServerArtifact,
  releaseImageIdOfArtifact,
  serializeServedArtifactLayout,
  type VersionArtifact,
} from "@karst/app-host/publication";
import { decodeProductionDeployArtifact } from "@karst/app-host/production-deploy-artifact";
import {
  productionHostBootFromProof,
  verifyProductionHostBootEnvelope,
} from "@karst/app-host/production-host-boot";

vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
}));

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function root() {
  const path = await mkdtemp(join(tmpdir(), "karst-production-publication-fs-"));
  roots.push(path);
  return path;
}
const selector = {
  head: { sessionId: "test", walEpoch: "epoch", seq: 1, projectId: `npr2_b3:${"a".repeat(32)}` },
  acceptedRevisionId: `apr2_b3:${"b".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"c".repeat(32)}`,
} satisfies ProjectPublicationActivationSelector;
const refused = {
  code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
  repair: { params: { reason: "publication-lock-refused" } },
};
const encoder = new TextEncoder();

function moduleOf(source: string) {
  const bytes = encoder.encode(source);
  const hash = hashCanonicalId("b3:", bytes) as `b3:${string}`;
  return Object.freeze({ bytes, hash, url: clientModuleUrl(hash), map: new Uint8Array() });
}

async function finalPublication(serverVersion = `b3:${"5".repeat(32)}`) {
  const projectId = `npr2_b3:${"1".repeat(32)}` as const;
  const cold = moduleOf("export default () => 'production';\n");
  const library = { ...moduleOf("export const runtime = true;\n"), exports: ["runtime"] };
  const server: VersionArtifact = Object.freeze({
    v: serverVersion,
    tenantId: "tenant-alpha",
    emitterAbi: "test-emitter-v1",
    routes: Object.freeze([]),
    residue: Object.freeze([]),
    nfProto: new Uint8Array([1, 2, 3]),
  });
  const serverBytes = encodeAcceptedServerArtifact(server);
  const occurrenceHead = Object.freeze({
    sessionId: "production-publisher",
    walEpoch: "epoch",
    seq: 0,
    projectId,
  });
  const acceptedRevisionId = `apr2_b3:${"2".repeat(32)}` as const;
  const acceptedTransitionId = `apt3_b3:${"9".repeat(32)}` as const;
  const rosterId = `b3:${"a".repeat(32)}` as const;
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: occurrenceHead,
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
  const png = Uint8Array.from(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwADhQGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  const svg = encoder.encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
  const ogg = Uint8Array.of(0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, 0x00, 0x00);
  const woff = new Uint8Array(44);
  woff.set(encoder.encode("wOFF"));
  new DataView(woff.buffer).setUint32(8, woff.byteLength);
  return prepareFinalBoundProjectPublicationV2({
    occurrence: {
      head: occurrenceHead,
      acceptedRevisionId,
      acceptedTransitionId,
      rosterId,
      sourceManifestId: `sm1_b3:${"3".repeat(32)}`,
      projectAssetManifestId: `pam1_b3:${"4".repeat(32)}`,
      normalizedProjectRevisionId: projectId,
    },
    sourceTarget,
    applicationPlan,
    signalPlan,
    removedSlots: [],
    client: {
      compilerExecutionId: cold.hash,
      claimManifest: clientRevisionClaimManifestV2({
        preaccept: clientRevisionClaimManifestV1({
          artifactAuthorityId: cold.hash,
          entry: "src/app.tsx#default",
          entryPath: "src/app.tsx",
          metadataRoot: null,
        }),
        sourceTarget,
        applicationPlan,
      }),
      cold,
      deltas: new Map(),
      library,
      dynamicModules: [],
      ecosystemTouched: [],
      environmentNames: [],
      authoredImportTables: [{ importer: "src/app.tsx", entries: [] }],
      projectNamespaces: [],
      classScopes: [],
      environmentFollowsInPlace: false,
      entry: "src/app.tsx#default",
      entryPath: "src/app.tsx",
      sourceModules: [{ path: "src/app.tsx", moduleId: `b3:${"6".repeat(32)}` }],
    } as never,
    serverArtifact: {
      id: hashCanonicalId("b3:", serverBytes) as `b3:${string}`,
      bytes: serverBytes,
    },
    facts: {
      source: { manifest: { manifestId: `sm1_b3:${"3".repeat(32)}` } },
      assets: {
        manifest: { manifestId: `pam1_b3:${"4".repeat(32)}` },
        saved: [
          {
            path: "public/fonts/brand.woff",
            contentId: projectAssetContentIdV1(woff),
            byteLength: woff.byteLength,
            mimeType: "font/woff",
            bytes: woff,
          },
          {
            path: "public/logo.png",
            contentId: projectAssetContentIdV1(png),
            byteLength: png.byteLength,
            mimeType: "image/png",
            bytes: png,
          },
          {
            path: "public/icon.svg",
            contentId: projectAssetContentIdV1(svg),
            byteLength: svg.byteLength,
            mimeType: "image/svg+xml",
            bytes: svg,
          },
          {
            path: "public/sounds/engine.ogg",
            contentId: projectAssetContentIdV1(ogg),
            byteLength: ogg.byteLength,
            mimeType: "audio/ogg",
            bytes: ogg,
          },
        ],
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

describe("production publication filesystem ownership", () => {
  it("reuses published file digests for serving entries without changing the image", async () => {
    const publication = await finalPublication();
    expect(
      publication.material.files.some((file) => file.storageKey.endsWith("client-revision.json")),
    ).toBe(true);
    const artifact = productionHostServingArtifact(publication, "tenant-alpha");
    // A fresh asset object has no in-process digest registration, so it computes the reference
    // image from the same bytes independently.
    const expected = await releaseImageIdOfArtifact(structuredClone(artifact));
    const counts = new Map<string, number>();
    const holder = globalThis as { __karstWorkSinkV1?: unknown };
    holder.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      expect(await releaseImageIdOfArtifact(artifact)).toBe(expected);
      expect(counts.get("server-host.asset-blake3")).toBe(0);
      expect(counts.get("server-host.entry-blake3")).toBe(1); // routes.json only.
      expect(counts.get("server-host.served-layout-asset-decode.bytes")).toBe(0);
    } finally {
      delete holder.__karstWorkSinkV1;
    }
  });

  it("decodes and admits the server artifact once from encode through activation", async () => {
    const counts: Record<string, number> = {};
    const holder = globalThis as { __karstWorkSinkV1?: unknown };
    holder.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => {
        counts[name] = (counts[name] ?? 0) + amount;
      },
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      // A server version no other case publishes, so no earlier decode is retained.
      const publication = await finalPublication(`b3:${"d".repeat(32)}`);
      const committed = publication;
      const exact = Object.freeze({
        head: committed.receipt.acceptedHead,
        acceptedRevisionId: committed.receipt.acceptedRevisionId!,
        acceptedRecordId: `aprr3_b3:${"9".repeat(32)}` as const,
      });
      // Activation reads the carrier through several readers.
      canonicalShapesForPublishedProject(committed);
      publishedEntitiesFromPublication(committed);
      expect(productionHostServingArtifact(committed, "tenant-alpha").v).toBe(
        `b3:${"d".repeat(32)}`,
      );
      // The host deploy wire carries the carrier's exact bytes: no second encode.
      const handoff = {
        activation: { publication: committed, selector: exact },
        candidateManifest: {
          publicationRef: committed.receipt.publicationRef,
          acceptedVersionId: committed.receipt.versionId,
          acceptedHead: exact.head,
          acceptedRevisionId: exact.acceptedRevisionId,
          acceptedRecordId: exact.acceptedRecordId,
        },
        processTenantId: "tenant-alpha",
        omitClientFiles: false,
        processModuleId: committed.receipt.versionId,
        canonicalShapes: canonicalShapesForPublishedProject(committed),
        publisher: createProductionHostActivationPublisher(),
        launch: { token: "1".repeat(32), generation: 1, manifestDigest: `b3:${"1".repeat(32)}` },
        hostBase: new Set<string>(),
      } as const;
      const bound = await bindProductionHostActivationInput(handoff);
      expect(bound.activationInput).not.toHaveProperty("rowRules");
      const wire = JSON.parse(Buffer.from(bound.artifactBytes).toString("utf8")) as {
        artifactBase64: string;
      };
      expect(wire.artifactBase64).toBe(
        publication.material.files.find((file) => file.role === "server-artifact")!.content,
      );
      expect({
        encodes: counts["server-host.artifact-codec-encode"],
        admissions: counts["server-host.admit-preview-artifact"],
        decodes: counts["server-host.artifact-codec-decode"] ?? 0,
      }).toEqual({ encodes: 1, admissions: 1, decodes: 0 });

      // The accepted record's row rules are signed into the activation input.
      const rowRules = [{ misfit: "enum/Task/state/archived", action: "map-value", to: "done" }];
      const ruled = await bindProductionHostActivationInput({ ...handoff, rowRules });
      expect(ruled.activationInput.rowRules).toEqual(rowRules);
      expect(ruled.bootEnvelope.payload.projectShapeActivationInput).toMatchObject({ rowRules });
      await expect(
        bindProductionHostActivationInput({ ...handoff, rowRules: [] }),
      ).rejects.toMatchObject({
        repair: { params: expect.objectContaining({ reason: "malformed-activation-shape" }) },
      });
      // Declared renames name a transition from a predecessor: without one they are malformed.
      const renames = [{ kind: "field", entity: "Task", from: "title", to: "name" }];
      await expect(
        bindProductionHostActivationInput({ ...handoff, renames }),
      ).rejects.toMatchObject({
        repair: { params: expect.objectContaining({ reason: "malformed-activation-shape" }) },
      });
    } finally {
      delete holder.__karstWorkSinkV1;
    }
  });

  it("seals only the exact final activation", async () => {
    const projectRoot = await root();
    const publication = await finalPublication();
    expect(() =>
      productionHostServingArtifact(
        {
          ...publication,
          material: {
            ...publication.material,
            files: publication.material.files.filter((file) => file.role !== "server-artifact"),
          },
        },
        "tenant-alpha",
      ),
    ).toThrow(/accepted server artifact carrier is malformed/);
    const committed = publication;
    const exactSelector = Object.freeze({
      head: committed.receipt.acceptedHead,
      acceptedRevisionId: committed.receipt.acceptedRevisionId!,
      acceptedRecordId: `aprr3_b3:${"9".repeat(32)}` as const,
    });

    const keys = ed25519Generate();
    const credential = join(projectRoot, "publisher.key");
    await writeFile(credential, `${formatEd25519Key(keys.secretKey)}\n`, { mode: 0o600 });
    const output = join(projectRoot, "deploy-output");
    const result = await writeProductionTenantDeployment(
      {
        tenantId: "tenant-alpha",
        selector: exactSelector,
        credentialPath: credential,
        targetModuleExecutorAbi: "module-executor-environment/2;test",
        generation: 1,
        outputDirectory: output,
      },
      publication,
    );
    const artifactBytes = await readFile(result.artifactPath);
    expect(result.artifactDigest).toBe(hashCanonicalId("b3:", artifactBytes));
    const deployed = decodeProductionDeployArtifact(
      JSON.parse(artifactBytes.toString("utf8")) as unknown,
    );
    expect(admitPreviewArtifact(deployed)).toEqual([]);
    // The standalone host serves browsers itself, so its image carries every client file.
    const clientFiles = publication.material.files.filter(
      (file) =>
        file.role === "client-module" ||
        file.role === "client-data" ||
        file.role === "client-manifest",
    );
    expect(clientFiles.map((file) => file.role)).toEqual(
      expect.arrayContaining(["client-module", "client-manifest"]),
    );
    for (const file of clientFiles)
      expect(deployed.assets).toContainEqual(
        expect.objectContaining({
          path: file.storageKey,
          bytesBase64: Buffer.from(file.content, file.encoding).toString("base64"),
        }),
      );
    expect(deployed.assets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "logo.png",
          contentType: "image/png",
          bytesBase64: expect.any(String),
        }),
        expect.objectContaining({
          path: "icon.svg",
          contentType: "image/svg+xml; charset=utf-8",
          bytesBase64: expect.any(String),
        }),
        expect.objectContaining({
          path: "sounds/engine.ogg",
          contentType: "audio/ogg",
          bytesBase64: Buffer.from("OggS\0\u0002\0\0", "latin1").toString("base64"),
        }),
        expect.objectContaining({
          path: "fonts/brand.woff",
          contentType: "font/woff",
          bytesBase64: expect.any(String),
        }),
      ]),
    );
    expect(
      Buffer.from(
        deployed.assets!.find((asset) => asset.path === "logo.png")!.bytesBase64,
        "base64",
      ),
    ).toEqual(
      Buffer.from(
        publication.material.files.find((file) => file.servedPath === "/logo.png")!.content,
        "base64",
      ),
    );
    expect(
      Buffer.from(
        deployed.assets!.find((asset) => asset.path === "fonts/brand.woff")!.bytesBase64,
        "base64",
      ),
    ).toEqual(
      Buffer.from(
        publication.material.files.find((file) => file.servedPath === "/fonts/brand.woff")!.content,
        "base64",
      ),
    );
    const verificationKey = formatEd25519Key(keys.publicKey);
    const boot = productionHostBootFromProof(
      verifyProductionHostBootEnvelope(
        JSON.parse(await readFile(result.bootPath, "utf8")) as unknown,
        verificationKey,
      ),
    );
    expect(boot.activationInput.acceptedSelector).toEqual(exactSelector);
    expect(boot.publication).toMatchObject({
      publicationRef: committed.receipt.publicationRef,
      publicationDigest: committed.material.publicationDigest,
      artifactDigest: result.artifactDigest,
      releaseImageId: result.releaseImageId,
    });

    const substituted = JSON.parse(artifactBytes.toString("utf8")) as {
      assets: Array<{ bytesBase64: string; contentId: string }>;
    };
    const replacement = Buffer.from("same-version-substitution", "utf8");
    substituted.assets[0]!.bytesBase64 = replacement.toString("base64");
    substituted.assets[0]!.contentId = hashCanonicalId("b3:", replacement);
    const substitutedPath = join(projectRoot, "substituted-artifact.json");
    const stage = join(projectRoot, "substituted-stage");
    await writeFile(substitutedPath, `${JSON.stringify(substituted)}\n`);
    await mkdir(stage);
    await expect(
      tenantActivationPublisherCommand([
        "admit-stage",
        "tenant-alpha",
        substitutedPath,
        result.bootPath,
        join(output, "publication.json"),
        "module-executor-environment/2;test",
        stage,
        verificationKey,
      ]),
    ).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      repair: { params: { reason: "durable-identity-mismatch" } },
    });
    await expect(
      readFile(join(stage, "tenant-alpha", result.versionId, "IMAGE"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  }, 60_000);

  it("reads accepted history only while no service holds the project lease", async () => {
    const projectRoot = await root();
    const project = { root: projectRoot, karstDirectory: join(projectRoot, ".karst") };
    await mkdir(project.karstDirectory);
    const lease = await acquireProjectMutationLease(project);
    try {
      await expect(
        publishProductionTenantDeployment({
          projectRoot,
          tenantId: "tenant-alpha",
          selector,
          credentialPath: join(projectRoot, "publisher.key"),
          targetModuleExecutorAbi: "module-executor-environment/2;test",
          generation: 1,
          outputDirectory: join(projectRoot, "deploy-output"),
        }),
      ).rejects.toMatchObject({
        code: "KST_MUTATION_LEASE_UNAVAILABLE",
        repair: { params: { reason: "held" } },
      });
    } finally {
      await lease.close();
    }
    await expect(readdir(projectRoot)).resolves.not.toContain("deploy-output");
  });

  it("binds an unchanged server image again with the image id it computed, equal to a cold computation", async () => {
    const publication = await finalPublication(`b3:${"e".repeat(32)}`);
    const template = publication.material.files.find(
      (file) => file.role === "browser-asset" && file.encoding === "utf8",
    )!;
    const withAsset = (content: string) =>
      ({
        ...publication,
        material: {
          ...publication.material,
          files: [
            ...publication.material.files,
            Object.freeze({
              ...template,
              servedPath: "/lib/bound.js",
              storageKey: "lib/bound.js",
              content,
              digest: hashCanonicalId("b3:", new TextEncoder().encode(content)),
            }),
          ],
        },
      }) as typeof publication;
    const nonce = globalThis.crypto.randomUUID();
    const a = withAsset(`export const a = "${nonce}";\n`);
    const b = withAsset(`export const b = "${nonce}";\n`);
    const selector = Object.freeze({
      head: publication.receipt.acceptedHead,
      acceptedRevisionId: publication.receipt.acceptedRevisionId!,
      acceptedRecordId: `aprr3_b3:${"8".repeat(32)}` as const,
    });
    const bind = (bound: typeof publication, revision: string) =>
      bindProductionHostActivationInput(
        {
          activation: { publication: bound, selector },
          candidateManifest: {
            publicationRef: bound.receipt.publicationRef,
            acceptedVersionId: bound.receipt.versionId,
            acceptedHead: selector.head,
            acceptedRevisionId: selector.acceptedRevisionId,
            acceptedRecordId: selector.acceptedRecordId,
          },
          processTenantId: "tenant-alpha",
          omitClientFiles: true,
          servingAssetRevision: `${nonce}:${revision}`,
          processModuleId: bound.receipt.versionId,
          canonicalShapes: canonicalShapesForPublishedProject(bound),
          publisher: createProductionHostActivationPublisher(),
          launch: { token: "1".repeat(32), generation: 1, manifestDigest: `b3:${"1".repeat(32)}` },
          hostBase: new Set<string>(),
        },
        "channel",
      );
    // A fresh copy carries no recorded computation: the cold image id of the same bytes.
    const cold = (artifact: VersionArtifact) => releaseImageIdOfArtifact(structuredClone(artifact));
    let reused = 0;
    let computed = 0;
    (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
      count: (name: string, amount: number) => {
        if (name === "project-service.serving-artifact.reused") reused += amount;
      },
      span: (name: string) => {
        if (name === "server-host.image-id") computed += 1;
      },
      mark: () => undefined,
    };
    try {
      const first = await bind(a, "1");
      expect(computed).toBe(1);
      // The same accepted artifact and retained asset entries: the same serving artifact and id.
      const second = await bind(a, "2");
      expect(second.artifact).toBe(first.artifact);
      expect(second.releaseImageId).toBe(first.releaseImageId);
      expect({ reused, computed }).toEqual({ reused: 1, computed: 1 });
      expect(second.releaseImageId).toBe(await cold(second.artifact));
      // A changed served asset builds and computes its own image.
      const changed = await bind(b, "3");
      expect(changed.artifact).not.toBe(first.artifact);
      expect(changed.releaseImageId).not.toBe(first.releaseImageId);
      expect(changed.releaseImageId).toBe(await cold(changed.artifact));
      // Back to the first image: its id again, whatever was kept.
      const back = await bind(a, "4");
      expect(back.releaseImageId).toBe(first.releaseImageId);
    } finally {
      delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
      for (const revision of ["1", "2", "3", "4"]) releaseServingAssets(`${nonce}:${revision}`);
    }
  });

  it("retains serving assets by content while a candidate references them", async () => {
    const publication = await finalPublication();
    const nonce = globalThis.crypto.randomUUID();
    // Above the former 256-entry bound: each content is encoded and hashed once while retained.
    const library = Array.from({ length: 300 }, (_, index) => {
      const content = `export const m${index} = "${nonce}";\n`;
      return Object.freeze({
        ...publication.material.files.find(
          (file) => file.role === "browser-asset" && file.encoding === "utf8",
        )!,
        servedPath: `/lib/m${index}.js`,
        storageKey: `lib/m${index}.js`,
        content,
        digest: hashCanonicalId("b3:", new TextEncoder().encode(content)),
      });
    });
    const withFiles = (files: typeof publication.material.files) =>
      ({ ...publication, material: { ...publication.material, files } }) as typeof publication;
    const a = withFiles([...publication.material.files, ...library]);
    const counted = (counter: string, step: () => void): number => {
      let count = 0;
      (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
        count: (name: string, amount: number) => {
          if (name === counter) count += amount;
        },
        span: () => undefined,
        mark: () => undefined,
      };
      try {
        step();
      } finally {
        delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
      }
      return count;
    };
    const encodes = (step: () => void): number =>
      counted("project-service.serving-assets-cache.miss", step);
    const retainedBefore = retainedServingContentCount();
    let first!: VersionArtifact;
    expect(
      encodes(() => {
        first = productionHostServingArtifact(a, "tenant-alpha", `${nonce}:a`);
      }),
    ).toBeGreaterThanOrEqual(library.length);
    let second!: VersionArtifact;
    expect(
      encodes(() => {
        second = productionHostServingArtifact(a, "tenant-alpha", `${nonce}:a2`);
      }),
    ).toBe(0);
    second.assets!.forEach((asset, index) => expect(asset).toBe(first.assets![index]));
    // The serving layout takes each asset's retained bytes: no base64 decode, and the same byte
    // objects, so image-entry digests are reused.
    let layout!: ReturnType<typeof serializeServedArtifactLayout>;
    expect(
      counted("server-host.served-layout-asset-decode.bytes", () => {
        layout = serializeServedArtifactLayout(second);
      }),
    ).toBe(0);
    const firstLayout = serializeServedArtifactLayout(first);
    layout.forEach((entry, index) => {
      if (entry.key.startsWith("assets/")) expect(entry.bytes).toBe(firstLayout[index]!.bytes);
    });

    // B changes one file: only its content is encoded and hashed.
    const target = library[0]!;
    const changedContent = `${target.content}// changed\n`;
    const b = withFiles([
      ...publication.material.files,
      {
        ...target,
        content: changedContent,
        digest: hashCanonicalId("b3:", new TextEncoder().encode(changedContent)),
      },
      ...library.slice(1),
    ]);
    let changed!: VersionArtifact;
    expect(
      encodes(() => {
        changed = productionHostServingArtifact(b, "tenant-alpha", `${nonce}:b`);
      }),
    ).toBe(1);
    const path = target.servedPath.slice(1);
    const asset = changed.assets!.find((entry) => entry.path === path)!;
    expect(asset).not.toBe(first.assets!.find((entry) => entry.path === path));
    expect(Buffer.from(asset.bytesBase64, "base64").toString("utf8")).toBe(changedContent);
    expect(asset.contentId).toBe(hashCanonicalId("b3:", new TextEncoder().encode(changedContent)));

    // A -> B -> A after A's last references are released: A's own content is encoded again.
    releaseServingAssets(`${nonce}:a`);
    releaseServingAssets(`${nonce}:a2`);
    let again!: VersionArtifact;
    expect(
      encodes(() => {
        again = productionHostServingArtifact(a, "tenant-alpha", `${nonce}:a3`);
      }),
    ).toBe(1);
    expect(again.assets!.find((entry) => entry.path === path)).not.toBe(
      first.assets!.find((entry) => entry.path === path),
    );

    // Disposal: releasing every candidate drops every retained content.
    releaseServingAssets(`${nonce}:b`);
    releaseServingAssets(`${nonce}:a3`);
    expect(retainedServingContentCount()).toBe(retainedBefore);
    // Without a candidate nothing is retained.
    productionHostServingArtifact(a, "tenant-alpha");
    expect(retainedServingContentCount()).toBe(retainedBefore);
  });

  it("encodes each served file once while a candidate retains its serving assets", async () => {
    const counts = new Map<string, number>();
    const during = (step: () => unknown) => {
      counts.clear();
      (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
        count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
        span: () => undefined,
        mark: () => undefined,
      };
      try {
        step();
      } finally {
        delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
      }
    };
    const publication = await finalPublication();
    const [first, second] = [globalThis.crypto.randomUUID(), globalThis.crypto.randomUUID()];
    try {
      during(() => productionHostServingArtifact(publication, "tenant-alpha", first));
      expect(counts.get("project-service.serving-assets-cache.miss")).toBeGreaterThan(0);
      expect(counts.get("project-service.published-file.encode")).toBe(
        counts.get("project-service.serving-assets-cache.miss"),
      );
      during(() => productionHostServingArtifact(publication, "tenant-alpha", second));
      expect(counts.get("project-service.published-file.encode") ?? 0).toBe(0);
    } finally {
      releaseServingAssets(first);
      releaseServingAssets(second);
    }
  });

  describe("publication lock through injected process facts", () => {
    const startTimes = (table: Readonly<Record<number, string | null>>): ProcessIdentity => ({
      ...nodeProcessIdentity,
      startTime: async (pid) => {
        if (!Object.hasOwn(table, pid)) throw new Error(`unexpected start-time read for ${pid}`);
        return table[pid]!;
      },
    });
    const facts = (table: Readonly<Record<number, string | null>>) => ({
      processIdentity: startTimes(table),
      activationLock: nodeActivationLock,
    });
    const writeOwner = async (home: string, tenant: string, pid: number, start: string) => {
      const lock = join(home, `${tenant}.publish.lock`);
      await mkdir(lock);
      await writeFile(
        join(lock, "owner.json"),
        JSON.stringify({ revision: 1, pid, start, token: "a".repeat(32) }),
      );
    };
    const owner = async (home: string, tenant: string) =>
      JSON.parse(
        await readFile(join(home, `${tenant}.publish.lock`, "owner.json"), "utf8"),
      ) as unknown;

    it("records the fake owner start time and releases by token", async () => {
      const home = await root();
      const token = (await productionPublicationLock(
        "acquire-lock",
        [home, "tenant-fake", "4242"],
        facts({ 4242: "777" }),
      ))!;
      expect(await owner(home, "tenant-fake")).toEqual({
        revision: 1,
        pid: 4242,
        start: "777",
        token,
      });
      await productionPublicationLock("release-lock", [home, "tenant-fake", token], facts({}));
      await expect(lstat(join(home, "tenant-fake.publish.lock"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    });

    it("refuses when the prior owner's fake start time still matches", async () => {
      const home = await root();
      await writeOwner(home, "tenant-live", 5151, "888");
      await expect(
        productionPublicationLock(
          "acquire-lock",
          [home, "tenant-live", "4242"],
          facts({ 4242: "777", 5151: "888" }),
        ),
      ).rejects.toMatchObject({
        ...refused,
        message:
          "KST_SERVER_ACTIVATION_HANDOFF_REFUSED: another publisher owns this tenant publication boundary",
      });
      expect(await owner(home, "tenant-live")).toMatchObject({ pid: 5151, start: "888" });
    });

    it.each([
      ["a reused pid", "999"],
      ["a gone owner", null],
    ] as const)(
      "replaces a stale owner whose fake start time shows %s",
      async (_label, priorStart) => {
        const home = await root();
        await writeOwner(home, "tenant-stale", 5151, "888");
        const token = (await productionPublicationLock(
          "acquire-lock",
          [home, "tenant-stale", "4242"],
          facts({ 4242: "777", 5151: priorStart }),
        ))!;
        expect(await owner(home, "tenant-stale")).toEqual({
          revision: 1,
          pid: 4242,
          start: "777",
          token,
        });
      },
    );

    it("never grants the lock without the acquirer's start time", async () => {
      const home = await root();
      await expect(
        productionPublicationLock(
          "acquire-lock",
          [home, "tenant-gone", "4242"],
          facts({ 4242: null }),
        ),
      ).rejects.toMatchObject({
        ...refused,
        message:
          "KST_SERVER_ACTIVATION_HANDOFF_REFUSED: publication lock ownership transition refused",
      });
      await expect(lstat(join(home, "tenant-gone.publish.lock"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    });

    it("refuses with today's guard timeout when the activation lock never acquires", async () => {
      const home = await root();
      let acquired = 0;
      const neverAcquires: ActivationLock = {
        acquire: async (_file, options) => {
          acquired += 1;
          expect(options).toEqual({ timeoutSeconds: 10 });
          throw new ActivationLockUnavailableError();
        },
      };
      await expect(
        productionPublicationLock("acquire-lock", [home, "tenant-timeout", "4242"], {
          processIdentity: startTimes({ 4242: "777" }),
          activationLock: neverAcquires,
        }),
      ).rejects.toMatchObject({
        ...refused,
        message:
          "KST_SERVER_ACTIVATION_HANDOFF_REFUSED: publication lock ownership transition refused",
      });
      expect(acquired).toBe(1);
      await expect(lstat(join(home, "tenant-timeout.publish.lock"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    });
  });

  it("serializes competing stale-lock recoverers without losing the winning owner", async () => {
    const home = await root();
    const lock = join(home, "tenant-race.publish.lock");
    await mkdir(lock);
    await writeFile(
      join(lock, "owner.json"),
      JSON.stringify({ revision: 1, pid: 2_147_483_647, start: "1", token: "a".repeat(32) }),
    );
    const contenders = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        productionPublicationLock("acquire-lock", [home, "tenant-race", String(process.pid)]),
      ),
    );
    const winners = contenders.filter((outcome) => outcome.status === "fulfilled");
    expect(winners).toHaveLength(1);
    const token = winners[0]!.value!;
    expect(JSON.parse(await readFile(join(lock, "owner.json"), "utf8"))).toMatchObject({
      token,
      pid: process.pid,
    });
    for (const outcome of contenders)
      if (outcome.status === "rejected") expect(outcome.reason).toMatchObject(refused);
    await productionPublicationLock("release-lock", [home, "tenant-race", token]);
  });

  it("retains the exact owner when a release races a fresh acquisition", async () => {
    const home = await root();
    const oldToken = (await productionPublicationLock("acquire-lock", [
      home,
      "tenant-release",
      String(process.pid),
    ]))!;
    const outcomes = await Promise.allSettled([
      productionPublicationLock("release-lock", [home, "tenant-release", oldToken]),
      productionPublicationLock("acquire-lock", [home, "tenant-release", String(process.pid)]),
    ]);
    expect(outcomes[0].status).toBe("fulfilled");
    const acquired = outcomes[1];
    const newToken =
      acquired.status === "fulfilled"
        ? acquired.value!
        : (await productionPublicationLock("acquire-lock", [
            home,
            "tenant-release",
            String(process.pid),
          ]))!;
    await expect(
      productionPublicationLock("release-lock", [home, "tenant-release", oldToken]),
    ).rejects.toMatchObject(refused);
    expect(
      JSON.parse(await readFile(join(home, "tenant-release.publish.lock", "owner.json"), "utf8")),
    ).toMatchObject({ token: newToken });
    await productionPublicationLock("release-lock", [home, "tenant-release", newToken]);
  });

  it.each(["directory", "owner"])(
    "retains a substituted lock %s at its final detach boundary",
    async (kind) => {
      const home = await root();
      const name = "tenant-exchange.publish.lock";
      const lock = join(home, name);
      const token = (await productionPublicationLock("acquire-lock", [
        home,
        "tenant-exchange",
        String(process.pid),
      ]))!;
      const original = filesystem.rename;
      let exchanged = false;
      vi.spyOn(filesystem, "rename").mockImplementation(async (source, destination) => {
        if (!exchanged && String(source).endsWith(`/${name}`)) {
          exchanged = true;
          if (kind === "directory") {
            await original(lock, join(home, "original"));
            await mkdir(lock);
            await writeFile(join(lock, "sentinel"), "unrelated sentinel");
          } else {
            await original(join(lock, "owner.json"), join(home, "original-owner.json"));
            await writeFile(join(lock, "owner.json"), "unrelated sentinel");
          }
        }
        return original(source, destination);
      });
      await expect(
        productionPublicationLock("release-lock", [home, "tenant-exchange", token]),
      ).rejects.toMatchObject(refused);
      expect(exchanged).toBe(true);
      const retired = (await readdir(home)).find((entry) => entry.startsWith(".karst-discard-"))!;
      expect(
        await readFile(
          join(home, retired, "entry", kind === "directory" ? "sentinel" : "owner.json"),
          "utf8",
        ),
      ).toBe("unrelated sentinel");
    },
  );

  it("refuses a guard symlink without touching its outside target", async () => {
    const home = await root();
    const outside = join(await root(), "sentinel");
    await writeFile(outside, "retained", { mode: 0o600 });
    await symlink(outside, join(home, ".tenant-link.publish.guard"));
    await expect(
      productionPublicationLock("acquire-lock", [home, "tenant-link", String(process.pid)]),
    ).rejects.toMatchObject(refused);
    expect(await readFile(outside, "utf8")).toBe("retained");
  });

  it("refuses a FIFO lock owner without blocking on its writer", async () => {
    const home = await root();
    await mkdir(join(home, "tenant-fifo.publish.lock"));
    execFileSync("mkfifo", [join(home, "tenant-fifo.publish.lock", "owner.json")]);
    await expect(
      productionPublicationLock("acquire-lock", [home, "tenant-fifo", String(process.pid)]),
    ).rejects.toMatchObject(refused);
  });

  it("refuses a publication root reached through a symlink ancestor", async () => {
    const home = await root();
    const outside = await root();
    await mkdir(join(outside, "locks"));
    await symlink(outside, join(home, "alias"), "dir");
    await expect(
      productionPublicationLock("acquire-lock", [
        join(home, "alias", "locks"),
        "tenant-parent",
        String(process.pid),
      ]),
    ).rejects.toMatchObject(refused);
  });
});
