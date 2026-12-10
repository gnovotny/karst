import { describe, expect, it, vi } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import * as hashing from "@karst/crypto";
import * as atlas from "@karst/atlas";
import { normalizeProjectModules, unitEnvironmentReadNamesV1 } from "@karst/nf-transform";
import {
  acceptedProjectCorrespondence,
  asReleaseImageId,
  admitUiPlanV1,
  authoredSiteRoster,
  certifiedSourceTargetV1,
  clientModuleUrl,
  ecosystemLibraryIdsHeader,
  libraryLinkLine,
  libraryLinkExports,
  libraryLinkPreloadLine,
  currentClientApplicationPlanV1,
  decodeUiArtifactV1,
  emptyRuntimeSignalPlanV1,
  nativeSolidDataOperationsEntryBytesOf,
  admitNativeSolidDataOperationsArtifact,
  nativeSolidDataOperationsEntryDigestV1,
  encodeUiArtifactV1,
  NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  type DirectProjectCorrespondenceV3,
  bindContentIdToBytes,
  releaseModuleUrl,
} from "@karst/atlas";
import {
  acceptedServerArtifactPieceIdsOfArtifact,
  acceptedServerArtifactPiecesOf,
  decodeAcceptedServerArtifact,
  encodeAcceptedServerArtifact,
  serializeServedArtifactLayout,
  type VersionArtifact,
} from "@karst/app-host/publication";
import {
  HostContent,
  decodeIssuerProductionDeployArtifact,
} from "@karst/app-host/production-deploy-artifact";
import {
  finalStyleArtifactV1,
  finalStyleCssV1,
  finalStyleEmittedAssetManifestV1,
} from "@karst/style-engine/final-style-codecs";
import {
  clientRevisionClaimManifestV1,
  clientRevisionClaimManifestV2,
  projectAssetContentIdV1,
  projectDeliveryIntentV4,
} from "@karst/authoring/project-session";

import {
  listedPublicationFiles,
  prepareFinalBoundProjectPublicationV2,
  projectClientDataBytes,
  publicationUiHandoffV1,
  projectBrowserShellRuntimeArtifact,
  projectPublicationEnvironmentNames,
  projectServingContractArtifact,
  projectedUiBrowserPublication,
  retainedAcceptedStylesheetV2,
  retainedProjectPublicationFromAcceptedRevision,
} from "../src/publication-store.js";
import {
  projectClientNfData,
  projectServerDataBytes,
  projectRevisionDataFile,
  projectRevisionUiPlan,
  projectPublicationUiHandoff,
  serverOwnedUiPlan,
} from "../src/publication-reader.js";
import { canonicalPublicationJson } from "../src/publication-receipt.js";
import {
  createPublicationReceiverV1,
  createPublicationSenderV1,
  type PostedPublicationV1,
} from "../src/publication-crossing.js";
import { projectLibraryPreloads } from "../src/project-library-preloads.js";
import { productionProgramServerSourceImage } from "../src/program-activations.js";
import {
  bindProductionHostActivationInput,
  canonicalShapesForPublishedProject,
  createProductionHostActivationPublisher,
  productionHostSourceOnlyArtifact,
} from "../src/production-host-activation.js";
import { createFinalProjectPublicationBuilderV2 } from "../src/project-delivery-materializer.js";
import * as frozenRuntime from "../src/publication-frozen.js";
import * as programStyles from "../src/program-styles.js";
import type { ProjectActivityEventV1 } from "../src/activity.js";
import { nfArtifact } from "../../app-host/test/fixtures/nf.js";
import {
  certifyClientRevisionPublicationOwnerV2,
  clientRevisionClaimOwnerV1,
  clientRevisionSourceMapUpdateV1,
  compileRevisionImage,
  materializeClientRevisionPublicationOwnerV1,
  transitionClientRevisionClaimOwnerV1,
} from "../../authoring/src/client-revision-core.js";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences.js";
import { AUTHORED_MAP_SOURCES } from "../../client-compiler/test/authored-source-map-fixture.js";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "../../client-compiler/test/frozen-client-library-fixture.js";
import { servingContractBlocks, servingContractDescriptors } from "./fixtures/serving-contract.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const hashCanonicalIdOriginal = hashCanonicalId;
const encoder = new TextEncoder();
const projectId = `npr2_b3:${"1".repeat(32)}` as const;
const acceptedRevisionId = `apr2_b3:${"2".repeat(32)}` as const;
const sourceManifestId = `sm1_b3:${"3".repeat(32)}` as const;
const projectAssetManifestId = `pam1_b3:${"4".repeat(32)}` as const;
const defaultCompileInputId = `sci2_b3:${"5".repeat(32)}` as const;
const head = Object.freeze({
  sessionId: "final-publication",
  walEpoch: "epoch",
  seq: 0,
  projectId,
});
const acceptedTransitionId = `apt3_b3:${"a".repeat(32)}` as const;
const rosterId = `b3:${"b".repeat(32)}` as const;

function moduleOf(source: string) {
  const bytes = encoder.encode(source);
  const hash = hashCanonicalId("b3:", bytes) as `b3:${string}`;
  return Object.freeze({ bytes, hash, url: clientModuleUrl(hash), map: new Uint8Array() });
}

/**
 * `coldSuffix`: text appended to the cold module.
 * `styleInput`: the stylesheet's compile input and CSS.
 */
function fixture(
  coldSuffix = "",
  styleInput: { readonly compileInputId?: `sci2_b3:${string}`; readonly css?: string } = {},
) {
  const compileInputId = styleInput.compileInputId ?? defaultCompileInputId;
  const cold = moduleOf("export default () => 'accepted';\n" + coldSuffix);
  const library = { ...moduleOf("export const runtime = true;\n"), exports: ["runtime"] };
  const png = Uint8Array.from(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwADhQGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  const css = finalStyleCssV1({
    revision: 1,
    bytes: encoder.encode(styleInput.css ?? ".hero{color:navy}\n"),
  });
  const emittedAssets = finalStyleEmittedAssetManifestV1({
    revision: 1,
    assets: [
      {
        path: "src/logo.png",
        contentId: projectAssetContentIdV1(png),
        byteLength: png.byteLength,
        mimeType: "image/png",
      },
    ],
  });
  const styleArtifact = finalStyleArtifactV1({
    revision: 1,
    cssContentId: css.cssContentId,
    emittedAssetManifestId: emittedAssets.manifestId,
    urlRewritePolicyId: hashCanonicalId("b3:", encoder.encode("style-policy")) as `b3:${string}`,
    css,
    emittedAssets,
  });
  const server: VersionArtifact = Object.freeze({
    v: `b3:${"6".repeat(32)}`,
    tenantId: "tenant",
    emitterAbi: "test-emitter-v1",
    routes: Object.freeze([]),
    residue: Object.freeze([]),
    nfProto: new Uint8Array([1, 2, 3]),
  });
  const serverBytes = encodeAcceptedServerArtifact(server);
  const serverArtifact = Object.freeze({
    id: hashCanonicalId("b3:", serverBytes) as `b3:${string}`,
    bytes: serverBytes,
  });
  const style = {
    binding: {
      artifactId: styleArtifact.artifactId,
      compileInputId,
      acceptedStyleStateId: `ass1_b3:${"7".repeat(32)}`,
    },
    material: {
      acceptedStyleState: { artifactId: styleArtifact.artifactId },
      compileInput: { compileInputId },
      projection: {
        selectedCssGraphId: `b3:${"8".repeat(32)}`,
        selectedAssets: [
          {
            path: "src/logo.png",
            contentId: projectAssetContentIdV1(png),
            byteLength: png.byteLength,
            mimeType: "image/png",
          },
        ],
      },
      epoch: { selectedCssGraphId: `b3:${"8".repeat(32)}` },
      artifact: styleArtifact,
    },
  } as never;
  const facts = {
    source: { manifest: { manifestId: sourceManifestId } },
    assets: {
      manifest: { manifestId: projectAssetManifestId },
      saved: [
        {
          path: "src/logo.png",
          contentId: projectAssetContentIdV1(png),
          byteLength: png.byteLength,
          mimeType: "image/png",
          bytes: png,
        },
      ],
    },
    normalized: { revision: { normalizedProjectRevisionId: projectId } },
    derived: { files: [{ path: "src/app.tsx" }] },
    resolutions: [
      {
        sourcePath: "src/app.tsx",
        specifier: "./App.css",
        domain: "stylesheet",
        status: "resolved",
        targetPath: "src/App.css",
      },
    ],
  } as never;
  return { cold, library, serverArtifact, style, styleArtifact, facts };
}

interface SuccessorTarget {
  readonly head: Omit<typeof head, "seq"> & { readonly seq: number };
  readonly rosterId: `b3:${string}`;
  readonly roster: ReturnType<typeof authoredSiteRoster>;
  readonly correspondence: DirectProjectCorrespondenceV3;
}

/** An exact successor with one retained module part. */
function successorTarget(): SuccessorTarget {
  const next = Object.freeze({ ...head, seq: 1 });
  const previousRoster = authoredSiteRoster({ revision: 1, head, rows: [] });
  const ref = { container: { kind: "module", modulePath: "src/app.tsx" }, siteId: "s0" } as const;
  const nextRoster = authoredSiteRoster({
    revision: 1,
    head: next,
    rows: [
      {
        kind: "statement",
        ref,
        sourceParent: null,
        occurrencePath: [{ parentKind: "Module", role: "statement", index: 0 }],
        contentId: `b3:${"c".repeat(32)}`,
        span: { start: 0, end: 1 },
        nfKind: "ExprStmt",
      },
    ],
  });
  return {
    head: next,
    rosterId: nextRoster.rosterId,
    roster: nextRoster,
    correspondence: acceptedProjectCorrespondence({
      fromHead: head,
      toHead: next,
      previousRosterId: previousRoster.rosterId,
      nextRosterId: nextRoster.rosterId,
      declarations: [],
      authoredSites: [{ kind: "add", next: ref }],
    }),
  };
}

function publicationInput(
  value = fixture(),
  successor?: SuccessorTarget,
  /** The successor's predecessor client image; another image unless given. */
  predecessorImage?: ReturnType<typeof asReleaseImageId>,
): Parameters<typeof prepareFinalBoundProjectPublicationV2>[0] {
  const targetHead = successor?.head ?? head;
  const targetRosterId = successor?.rosterId ?? rosterId;
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: targetHead,
    acceptedRevisionId,
    acceptedTransitionId,
    ...(successor === undefined
      ? {}
      : { correspondenceId: successor.correspondence.correspondenceId }),
    rosterId: targetRosterId,
  });
  const predecessorImageId =
    successor === undefined ? null : (predecessorImage ?? asReleaseImageId(`b3:${"d".repeat(32)}`));
  const applicationPlan = currentClientApplicationPlanV1({
    revision: 1,
    sourceTarget,
    imageId: asReleaseImageId(value.cold.hash),
    predecessorImageId,
    bindings: [],
    renames: [],
    disposals: [],
  });
  const signalPlan = emptyRuntimeSignalPlanV1(
    sourceTarget,
    asReleaseImageId(value.cold.hash),
    predecessorImageId,
  );
  return {
    occurrence: {
      head: targetHead,
      acceptedRevisionId,
      acceptedTransitionId,
      rosterId: targetRosterId,
      sourceManifestId,
      projectAssetManifestId,
      normalizedProjectRevisionId: projectId,
    },
    sourceTarget,
    ...(successor === undefined ? {} : { correspondence: successor.correspondence }),
    applicationPlan,
    signalPlan,
    removedSlots: [],
    client: {
      compilerExecutionId: value.cold.hash,
      claimManifest: clientRevisionClaimManifestV2({
        preaccept: clientRevisionClaimManifestV1({
          artifactAuthorityId: value.cold.hash,
          entry: "src/app.tsx#default",
          entryPath: "src/app.tsx",
          metadataRoot: null,
        }),
        sourceTarget,
        applicationPlan,
      }),
      cold: value.cold,
      deltas: new Map(),
      library: value.library,
      dynamicModules: [],
      ecosystemTouched: [],
      environmentNames: [],
      authoredImportTables: [{ importer: "src/app.tsx", entries: [] }],
      projectNamespaces: [{ namespaceId: "namespace", path: "src/Lazy.tsx", exports: [] }],
      classScopes: [],
      environmentFollowsInPlace: false,
      entry: "src/app.tsx#default",
      entryPath: "src/app.tsx",
      sourceModules: [{ path: "src/app.tsx", moduleId: `b3:${"9".repeat(32)}` }],
    } as never,
    serverArtifact: value.serverArtifact,
    facts: value.facts,
    style: value.style,
    selectedCssEntries: ["src/App.css"],
    styleAuthority: { revision: 2, authorityId: `b3:${"b".repeat(32)}` },
    runtimeInputs: {
      installedGraphIdentity: `b3:${"c".repeat(32)}`,
      library: value.library,
      browserShell: {
        indexHtml: "<!doctype html><main id=host-root></main>",
        shellJs: "export const shell = true;\n",
        bootGuardJs: "export {};\n",
        shellCss: "#host-root{display:block}\n",
      },
    },
  };
}

function projectedPublicationInput(
  withDebug = false,
  routePath = "/",
  successor?: SuccessorTarget,
): Parameters<typeof prepareFinalBoundProjectPublicationV2>[0] {
  const base = publicationInput(fixture(), successor);
  const fullCold = moduleOf("export const SERVER_ONLY_SECRET = 'never browser served';\n");
  const fullDelta = moduleOf("export const SERVER_ONLY_DELTA = 'never browser served';\n");
  const source = encoder.encode("export const CLIENT_ISLAND = 'selected';\r\n");
  const sourceHash = hashCanonicalId("b3:", source) as `b3:${string}`;
  const prefix = `/m/debug/p-${encodeURIComponent(".")}`;
  const sourceUrl = `${prefix}/sources/${sourceHash.replace(":", "-")}/src/Island.tsx`;
  const map = encoder.encode(
    JSON.stringify({
      version: 3,
      names: [],
      mappings: "AAAA",
      sources: [`./sources/${sourceHash.replace(":", "-")}/src/Island.tsx`],
    }),
  );
  const mapHash = hashCanonicalId("b3:", map) as `b3:${string}`;
  const mapUrl = `${prefix}/${mapHash.replace(":", "-")}.map`;
  const island = Object.freeze({
    ...moduleOf(
      "export const CLIENT_ISLAND = 'selected';\n" +
        (withDebug
          ? `//# sourceMappingURL=./debug/p-${encodeURIComponent(".")}/${mapHash.replace(":", "-")}.map\n`
          : ""),
    ),
    ...(withDebug
      ? {
          debugArtifacts: Object.freeze([
            Object.freeze({ kind: "source-map" as const, url: mapUrl, hash: mapHash, bytes: map }),
            Object.freeze({
              kind: "source" as const,
              url: sourceUrl,
              hash: sourceHash,
              bytes: source,
            }),
          ]),
        }
      : {}),
  });
  const serverModule = "export default () => 'server-owned';\n";
  const serverDigest = hashCanonicalId("b3:", encoder.encode(serverModule));
  const nativeDataBytes = nativeSolidDataOperationsEntryBytesOf(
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
        routes: [
          { routeId: "root", pathContract: routePath, children: [], preloadQueryUseSiteIds: [] },
        ],
      },
      routes: [{ routeId: "root", pathContract: routePath }],
    }),
  );
  const sourceRoster = successor?.roster ?? authoredSiteRoster({ revision: 1, head, rows: [] });
  const plan = admitUiPlanV1({
    revision: 1,
    sourceRosterId: sourceRoster.rosterId,
    compilerInputId: hashCanonicalId("b3:", encoder.encode("inputs")),
    nativeDataDigest: nativeSolidDataOperationsEntryDigestV1(nativeDataBytes),
    browserEntryKey: `assets/${island.url.slice(1)}`,
    entry: {
      server: {
        entryKey: "uiModules/root.js",
        exportName: "default",
        declarationSlot: "src/app.tsx#default",
      },
      client: null,
    },
    modules: [
      { entryKey: "uiModules/root.js", digest: serverDigest, side: "server" },
      { entryKey: `assets/${island.url.slice(1)}`, digest: island.hash, side: "client" },
      {
        entryKey: `assets/${base.client.library.url.slice(1)}`,
        digest: base.client.library.hash,
        side: "client",
      },
    ],
    sites: [],
    slots: [],
    regions: [],
    routeIds: [],
    queryUseSiteIds: [],
    renderAuthority: "permissive-node-managed-reads",
    retention: "ineligible",
  });
  const server: VersionArtifact = Object.freeze({
    v: `b3:${"6".repeat(32)}`,
    tenantId: "tenant",
    emitterAbi: "test-emitter-v1",
    routes: Object.freeze([]),
    residue: Object.freeze([]),
    nfProto: new Uint8Array([1, 2, 3]),
    nativeSolidDataOperations: nativeDataBytes,
    uiArtifact: encodeUiArtifactV1({
      plan,
      sourceRoster,
      serverModules: { "uiModules/root.js": serverModule },
    }),
    assets: [
      {
        path: island.url.slice(1),
        contentType: "text/javascript" as const,
        bytesBase64: Buffer.from(island.bytes).toString("base64"),
        contentId: hashCanonicalId("b3:", island.bytes),
        ...(island.debugArtifacts === undefined
          ? {}
          : {
              clientDebugArtifacts: island.debugArtifacts.map(({ kind, url, hash }) => ({
                kind,
                url,
                hash,
              })),
            }),
      },
      {
        path: base.client.library.url.slice(1),
        contentType: "text/javascript" as const,
        bytesBase64: Buffer.from(base.client.library.bytes).toString("base64"),
        contentId: hashCanonicalId("b3:", base.client.library.bytes),
      },
    ],
  });
  const serverBytes = encodeAcceptedServerArtifact(server);
  const applicationPlan = currentClientApplicationPlanV1({
    ...base.applicationPlan,
    imageId: asReleaseImageId(fullCold.hash),
  });
  const signalPlan = emptyRuntimeSignalPlanV1(
    base.sourceTarget,
    asReleaseImageId(fullCold.hash),
    base.applicationPlan.predecessorImageId,
  );
  return {
    ...base,
    applicationPlan,
    signalPlan,
    client: {
      ...base.client,
      compilerExecutionId: fullCold.hash,
      cold: fullCold,
      uiBrowserModules: [island, base.client.library],
      deltas: new Map([["src/app.tsx#default", fullDelta]]),
      claimManifest: clientRevisionClaimManifestV2({
        preaccept: clientRevisionClaimManifestV1({
          artifactAuthorityId: fullCold.hash,
          entry: base.client.entry,
          entryPath: base.client.entryPath,
          metadataRoot: null,
        }),
        sourceTarget: base.sourceTarget,
        applicationPlan,
      }),
    },
    serverArtifact: {
      id: hashCanonicalId("b3:", serverBytes) as `b3:${string}`,
      bytes: serverBytes,
    },
  };
}

/** Counts `createSourceFile` calls, which emission makes once per emitted server module. */
const typeScriptParses = vi.hoisted(() => ({ count: 0 }));
vi.mock("@typescript/typescript6", async (importOriginal) => {
  const actual = await importOriginal<{ default: object }>();
  const ts = actual.default as { createSourceFile: (...args: unknown[]) => unknown };
  return {
    ...actual,
    default: new Proxy(ts, {
      get: (target, key, receiver) =>
        key === "createSourceFile"
          ? (...args: unknown[]) => {
              typeScriptParses.count += 1;
              return target.createSourceFile(...args);
            }
          : Reflect.get(target, key, receiver),
    }),
  };
});

function withServerArtifact(
  input: Parameters<typeof prepareFinalBoundProjectPublicationV2>[0],
  mutate: (server: VersionArtifact) => VersionArtifact,
): Parameters<typeof prepareFinalBoundProjectPublicationV2>[0] {
  const server = decodeAcceptedServerArtifact(input.serverArtifact.bytes);
  const bytes = encodeAcceptedServerArtifact(mutate(server));
  return {
    ...input,
    serverArtifact: { id: hashCanonicalId("b3:", bytes) as `b3:${string}`, bytes },
  };
}

describe("final project publication", () => {
  it("reuses exact compiler-owned debug files across publications while verifying foreign descriptors", async () => {
    const project = await normalizeProjectModules(AUTHORED_MAP_SOURCES, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    });
    const library = await frozenClientLibraryFixture();
    const ecosystem = await frozenEcosystemModuleFixture();
    const manifest = await compileRevisionImage({
      project,
      projectId: ".",
      authoredSourceMaps: true,
      authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(project, head),
      clientEcosystemBuilder: Object.assign(async () => ecosystem, { library }),
      ports: { publish: async (modules) => ({ imageId: asReleaseImageId(modules[0]!.hash) }) },
    });
    const a = clientRevisionClaimOwnerV1(manifest);
    if (a === undefined) throw new Error("compiler claim missing");
    const bSources = AUTHORED_MAP_SOURCES.map((file) =>
      file.path === "src/Card.tsx"
        ? { ...file, source: `// formatted B\r\n\r\n${file.source}` }
        : file,
    );
    const bProject = await normalizeProjectModules(bSources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    });
    const card = bProject.files.find((file) => file.path === "src/Card.tsx")!;
    const unchanged = Object.freeze({ kind: "unchanged" as const });
    const b = transitionClientRevisionClaimOwnerV1({
      before: a,
      changes: [],
      current: {
        server: unchanged,
        native: unchanged,
        ecosystem: unchanged,
        compiler: unchanged,
        sourceMaps: { kind: "current", value: [clientRevisionSourceMapUpdateV1(a, card)] },
      },
    });
    const inputFor = async (owner: typeof a) => {
      const client = await materializeClientRevisionPublicationOwnerV1(owner);
      const input = publicationInput();
      const imageId = asReleaseImageId(client.compilerExecutionId);
      const applicationPlan = currentClientApplicationPlanV1({ ...input.applicationPlan, imageId });
      return {
        ...input,
        applicationPlan,
        signalPlan: emptyRuntimeSignalPlanV1(input.sourceTarget, imageId, null),
        runtimeInputs: {
          ...input.runtimeInputs,
          library: { ...client.library, exports: library.exports },
        },
        client: certifyClientRevisionPublicationOwnerV2({
          owner,
          publication: client,
          sourceTarget: input.sourceTarget,
          applicationPlan,
        }),
      };
    };
    const aInput = await inputFor(a);
    const bInput = await inputFor(b);
    const first = await prepareFinalBoundProjectPublicationV2(aInput);
    const second = await prepareFinalBoundProjectPublicationV2(bInput);
    const debug = (publication: typeof first, suffix: string) =>
      publication.material.files.find(
        (file) => file.role === "client-debug" && file.servedPath.endsWith(suffix),
      )!;
    const app = debug(first, "/src/App.tsx");
    expect(Object.isFrozen(app)).toBe(true);
    expect(debug(second, "/src/App.tsx")).toBe(app);
    expect(debug(second, "/src/Card.tsx")).not.toBe(debug(first, "/src/Card.tsx"));
    expect(debug(second, "/src/Card.tsx").content).toBe(bSources[0]!.source);
    const map = aInput.client.cold!.debugArtifacts!.find(
      (artifact) => artifact.kind === "source-map",
    )!;
    expect(second.material.files.some((file) => file.servedPath === map.url)).toBe(false);
    expect(first.material.files.find((file) => file.servedPath === map.url)!.digest).toBe(map.hash);
    const source = aInput.client.cold!.debugArtifacts!.find(
      (artifact) => artifact.url === app.servedPath,
    )!;
    const foreign = (artifact: typeof source) => ({
      ...moduleOf("export const foreign = true;\n"),
      debugArtifacts: [artifact],
    });
    const ordinary = publicationInput();
    const foreignOwner = await prepareFinalBoundProjectPublicationV2({
      ...ordinary,
      client: { ...ordinary.client, dynamicModules: [foreign(source)] },
    });
    // A foreign descriptor is verified (below); its file then equals the compiler-owned one.
    expect(debug(foreignOwner, "/src/App.tsx").digest).toBe(source.hash);
    await expect(
      prepareFinalBoundProjectPublicationV2({
        ...aInput,
        client: {
          ...aInput.client,
          dynamicModules: [foreign({ ...source, bytes: encoder.encode("corrupt") })],
        },
      }),
    ).rejects.toThrow(/one client debug route names different bytes/);
    await expect(
      prepareFinalBoundProjectPublicationV2({
        ...aInput,
        client: {
          ...aInput.client,
          dynamicModules: [foreign({ ...source, url: source.url.replace("b3-", "b3-0") })],
        },
      }),
    ).rejects.toThrow(/client debug artifact route differs/);

    const bytes = encoder.encode("export const foreignSource = true;\n");
    const hash = hashCanonicalId("b3:", bytes) as `b3:${string}`;
    const foreignSource = {
      kind: "source" as const,
      bytes,
      hash,
      url: `/m/debug/p-./sources/${hash.replace(":", "-")}/src/Foreign.ts`,
    };
    const foreignInput = {
      ...aInput,
      client: { ...aInput.client, dynamicModules: [foreign(foreignSource)] },
    };
    const foreignFirst = await prepareFinalBoundProjectPublicationV2(foreignInput);
    const foreignSecond = await prepareFinalBoundProjectPublicationV2(foreignInput);
    expect(debug(foreignSecond, "/src/Foreign.ts").digest).toBe(hash);
    bytes.fill(0);
    await expect(prepareFinalBoundProjectPublicationV2(foreignInput)).rejects.toThrow(
      /client debug artifact bytes differ/,
    );
    expect(debug(foreignFirst, "/src/Foreign.ts").content).toBe(
      "export const foreignSource = true;\n",
    );
  });

  it("publishes the server artifact's modules as pieces under their ids and keeps unchanged piece files", async () => {
    const linked = await nfArtifact({
      v: "pieces",
      tenantId: "tenant",
      source: `export function hello() { "use server"; return 1; }`,
      additionalSources: [{ path: "app/other.ts", source: "export const other = 2;\n" }],
    });
    const input = withServerArtifact(publicationInput(), (server) => ({
      ...server,
      canonicalProject: linked.canonicalProject,
    }));
    const ids = [
      ...acceptedServerArtifactPieceIdsOfArtifact(
        decodeAcceptedServerArtifact(input.serverArtifact.bytes),
      ),
    ].sort();
    expect(ids.length).toBeGreaterThan(1);
    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    global.__karstWorkSinkV1 = {
      count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      const publication = await prepareFinalBoundProjectPublicationV2(input);
      const pieces = (value: typeof publication) =>
        value.material.files.filter((file) => file.role === "server-piece");
      expect(
        pieces(publication)
          .map((file) => file.digest)
          .sort(),
      ).toEqual(ids);
      for (const file of pieces(publication)) {
        expect(file.storageKey).toBe(`server/pieces/${file.digest.replace(":", "-")}.json`);
        expect(file.servedPath).toBe(
          `/__karst/internal/server/pieces/${file.digest.replace(":", "-")}.json`,
        );
      }
      // The pieces were encoded and hashed with the artifact: publishing encodes and hashes none.
      expect(counts.get("server-host.artifact-piece-encode.bytes") ?? 0).toBe(0);
      expect(counts.get("server-host.artifact-piece-verify.bytes") ?? 0).toBe(0);
      const server = publication.material.files.find((file) => file.role === "server-artifact")!;
      expect(Buffer.from(server.content, "base64").toString("utf8")).not.toContain(
        pieces(publication)[0]!.content,
      );

      // A later publication of the same artifact keeps each piece's file.
      const again = await prepareFinalBoundProjectPublicationV2(input);
      for (const file of pieces(again))
        expect(file).toBe(pieces(publication).find((prior) => prior.digest === file.digest));
    } finally {
      delete global.__karstWorkSinkV1;
    }
  });

  it("encodes binary owner bytes as base64 and the native index and UI carrier as UTF-8 pieces", async () => {
    // Raw NF bytes can be binary while the native index and module bodies are canonical JSON.
    const input = withServerArtifact(
      projectedPublicationInput(false, `/${"a".repeat(200)}`),
      (server) => ({ ...server, nfProto: Uint8Array.of(0xff, 0x80, 0) }),
    );
    const server = decodeAcceptedServerArtifact(input.serverArtifact.bytes);
    const operations = server.nativeSolidDataOperations!;
    const carrier = server.uiArtifact!;
    const publication = await prepareFinalBoundProjectPublicationV2(input);
    const pieceFile = (bytes: Uint8Array) =>
      publication.material.files.find(
        (file) => file.role === "server-piece" && file.digest === hashCanonicalId("b3:", bytes),
      )!;
    expect(() => new TextDecoder("utf-8", { fatal: true }).decode(server.nfProto)).toThrow();
    expect(pieceFile(server.nfProto)).toMatchObject({
      encoding: "base64",
      content: Buffer.from(server.nfProto).toString("base64"),
    });
    expect(pieceFile(operations)).toMatchObject({
      encoding: "utf8",
      content: new TextDecoder().decode(operations),
    });
    // The UI carrier is a UTF-8 index; its binary and module pieces live under their own ids.
    expect(pieceFile(carrier)).toMatchObject({
      encoding: "utf8",
      content: new TextDecoder("utf-8", { fatal: true }).decode(carrier),
    });
  });

  it("carries the certified compiler execution identity through publication", async () => {
    const input = publicationInput();
    const publication = await prepareFinalBoundProjectPublicationV2(input);
    const manifest = JSON.parse(
      publication.material.files.find((file) => file.storageKey === "assets/client-revision.json")!
        .content,
    ) as Record<string, unknown>;
    expect(manifest.compilerExecutionId).toBe(input.client.claimManifest.compilerExecutionId);
    await expect(
      prepareFinalBoundProjectPublicationV2({
        ...input,
        client: { ...input.client, compilerExecutionId: `b3:${"f".repeat(32)}` },
      }),
    ).rejects.toThrow(/accepted occurrence/);
  });

  it("publishes the names a real client compile read, from its chunks and its interpreted units", async () => {
    const sources = [
      {
        path: "src/Card.tsx",
        source:
          '"use interpreter";\n' +
          "export function Card() { const { PUBLIC_UNIT_DESTRUCTURED } = import.meta.env;\n" +
          "  return <p>{import.meta.env.PUBLIC_UNIT}{import.meta.env?.PUBLIC_UNIT_OPTIONAL}{PUBLIC_UNIT_DESTRUCTURED}</p>; }\n",
      },
      {
        path: "src/App.tsx",
        source:
          "import { Card } from './Card';\n" +
          "function named(name: string) { return import.meta.env[name]; }\n" +
          "export default function App() {\n" +
          "  return <main title={named('PUBLIC_COMPUTED')}>{import.meta.env?.PUBLIC_OPTIONAL}" +
          "{import.meta.env[`PUBLIC_TEMPLATE`]}{import.meta.env['PUBLIC_INDEX']}<Card /></main>;\n}\n",
      },
    ];
    const project = await normalizeProjectModules(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    });
    const library = await frozenClientLibraryFixture();
    const ecosystem = await frozenEcosystemModuleFixture();
    const manifest = await compileRevisionImage({
      project,
      projectId: ".",
      authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(project, head),
      clientEcosystemBuilder: Object.assign(async () => ecosystem, { library }),
      ports: { publish: async (modules) => ({ imageId: asReleaseImageId(modules[0]!.hash) }) },
    });
    const owner = clientRevisionClaimOwnerV1(manifest);
    if (owner === undefined) throw new Error("compiler claim missing");
    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    global.__karstWorkSinkV1 = {
      count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    const walked = () => counts.get("nf.environment-read-names.units-walked") ?? 0;
    try {
      let units: readonly { readonly unit: { readonly path: string } }[] = [];
      const inputFor = async (claim: typeof owner) => {
        const client = await materializeClientRevisionPublicationOwnerV1(claim);
        units = [...client.interpreted!.prepared.units.values()];
        const input = publicationInput();
        const imageId = asReleaseImageId(client.compilerExecutionId);
        const applicationPlan = currentClientApplicationPlanV1({
          ...input.applicationPlan,
          imageId,
        });
        return {
          ...input,
          applicationPlan,
          signalPlan: emptyRuntimeSignalPlanV1(input.sourceTarget, imageId, null),
          runtimeInputs: {
            ...input.runtimeInputs,
            library: { ...client.library, exports: library.exports },
          },
          client: certifyClientRevisionPublicationOwnerV2({
            owner: claim,
            publication: client,
            sourceTarget: input.sourceTarget,
            applicationPlan,
          }),
          // The record and units the builder stores beside the client image.
          interpreted: {
            recordId: client.interpreted!.prepared.id,
            artifacts: [
              {
                id: client.interpreted!.prepared.id,
                bytes: client.interpreted!.prepared.recordBytes,
              },
              ...[...client.interpreted!.prepared.recordParts].map(([id, bytes]) => ({
                id,
                bytes,
              })),
              ...[...client.interpreted!.prepared.units.values()].map((unit) => ({
                id: unit.id,
                bytes: unit.bytes,
              })),
            ],
          },
        };
      };
      const publication = await prepareFinalBoundProjectPublicationV2(await inputFor(owner));
      // The compiled App's chunks give member, optional-chain, template and string-index keys;
      // the interpreted Card unit gives member, optional-chain and destructured keys. A computed
      // key names nothing.
      const expected = [
        "PUBLIC_INDEX",
        "PUBLIC_OPTIONAL",
        "PUBLIC_TEMPLATE",
        "PUBLIC_UNIT",
        "PUBLIC_UNIT_DESTRUCTURED",
        "PUBLIC_UNIT_OPTIONAL",
      ];
      expect(projectPublicationEnvironmentNames(publication)).toEqual(expected);
      // Only Card is an NF unit, so App's names reached the list through its compiled chunks.
      expect(units.map((unit) => unit.unit.path)).toEqual(["src/Card.tsx"]);
      expect(unitEnvironmentReadNamesV1(units as never)).toEqual([
        "PUBLIC_UNIT",
        "PUBLIC_UNIT_DESTRUCTURED",
        "PUBLIC_UNIT_OPTIONAL",
      ]);
      expect(walked()).toBeGreaterThan(0);

      // A successor that keeps the interpreted record walks none of its units again.
      counts.clear();
      const card = project.files.find((file) => file.path === "src/Card.tsx")!;
      const unchanged = Object.freeze({ kind: "unchanged" as const });
      const successor = transitionClientRevisionClaimOwnerV1({
        before: owner,
        changes: [],
        current: {
          server: unchanged,
          native: unchanged,
          ecosystem: unchanged,
          compiler: unchanged,
          sourceMaps: { kind: "current", value: [clientRevisionSourceMapUpdateV1(owner, card)] },
        },
      });
      const next = await prepareFinalBoundProjectPublicationV2(await inputFor(successor));
      expect(projectPublicationEnvironmentNames(next)).toEqual(expected);
      expect(walked()).toBe(0);
    } finally {
      delete global.__karstWorkSinkV1;
    }
  });

  it("lists the names the server artifact collected at emission and reads them without parsing code", async () => {
    typeScriptParses.count = 0;
    const linked = await nfArtifact({
      v: "environment-names",
      tenantId: "tenant",
      source: `import { other } from "./other";\nexport function hello() { "use server"; return [process.env.HELLO_NAME, ...other()]; }`,
      additionalSources: [
        {
          path: "app/other.ts",
          source: `export const other = () => [process.env["OTHER_NAME"], import.meta.env.PUBLIC_NOTE];\n`,
        },
      ],
    });
    // Emission parsed its output once per emitted module and listed the reads there.
    expect(typeScriptParses.count).toBeGreaterThan(0);
    expect(linked.environmentNames).toEqual(
      expect.arrayContaining(["HELLO_NAME", "OTHER_NAME", "PUBLIC_NOTE"]),
    );
    const input = withServerArtifact(publicationInput(), (server) => ({
      ...server,
      environmentNames: linked.environmentNames,
    }));
    typeScriptParses.count = 0;
    const publication = await prepareFinalBoundProjectPublicationV2(input);
    expect(projectPublicationEnvironmentNames(publication)).toEqual(
      expect.arrayContaining(["HELLO_NAME", "OTHER_NAME", "PUBLIC_NOTE"]),
    );
    // Publication and the Secrets status read parse no code.
    expect(typeScriptParses.count).toBe(0);
  });

  it("publishes the environment names its owners collected", async () => {
    const base = publicationInput();
    const input = withServerArtifact(
      {
        ...base,
        client: { ...base.client, environmentNames: ["PUBLIC_BANNER", "SIGNING_KEY"] },
      },
      (server) => ({ ...server, environmentNames: ["DATABASE_URL", "SIGNING_KEY", "x-api-key"] }),
    );
    const publication = await prepareFinalBoundProjectPublicationV2(input);
    // One sorted list of both owners' names, without the names `.env` cannot set.
    const expected = ["PUBLIC_BANNER", "SIGNING_KEY"];
    expect(projectPublicationEnvironmentNames(publication)).toEqual(expected);
    expect(publication.checkpoint.environmentNames).toEqual(expected);
    // A client owner without its names refuses the publication.
    await expect(
      prepareFinalBoundProjectPublicationV2({
        ...input,
        client: { ...input.client, environmentNames: undefined } as never,
      }),
    ).rejects.toThrow(/client publication lacks its environment names/);
  });

  it("reports distinct source-map warnings in deterministic order without blocking publication", async () => {
    const input = publicationInput();
    const warning = (path: string) => {
      const params = { stage: "binding" as const, path, reason: "missing-origin" as const };
      return {
        code: "KST_CLIENT_SOURCE_MAP_PARTIAL" as const,
        fault: "system" as const,
        severity: "warning" as const,
        message: `Source map origin unavailable for ${path}`,
        params,
        repair: { id: "report-system-fault" as const, params },
      };
    };
    const first = warning("src/A.tsx");
    const second = warning("src/B.tsx");
    const emit = vi.fn((_event: ProjectActivityEventV1) => {
      throw new Error("observer unavailable");
    });
    const load = vi
      .spyOn(frozenRuntime, "loadFrozenProjectRuntimeInputs")
      .mockResolvedValue(input.runtimeInputs);
    // The program style archive is optional publication material and not under test here.
    const programStyle = vi
      .spyOn(programStyles, "prepareProgramStylePublicationV1")
      .mockResolvedValue(undefined as never);
    try {
      const builder = createFinalProjectPublicationBuilderV2({
        authorities: async () => ({ styleAuthority: input.styleAuthority }) as never,
        installedRuntimeAuthority: {} as never,
        emit,
      });
      const prepared = {
        ...input,
        client: input.client.cold,
        clientPublication: { ...input.client, sourceMapWarnings: [second, first, second] },
        prepared: { admissionConfiguration: {} },
        ecosystemArtifacts: [],
        observeWork: vi.fn(),
      } as never;
      const result = await builder.build(prepared);
      expect(result.intent.clientArtifactId).toBe(input.client.cold!.hash);
      expect(emit.mock.calls.map(([event]) => event)).toEqual(
        [first, second].map((diagnostic) => ({
          kind: "note",
          component: "source-maps",
          level: "warn",
          message: diagnostic.message,
          detail: { head: input.occurrence.head, diagnostic },
        })),
      );
      const serving = result.artifacts.find(
        (artifact) => artifact.id === result.intent.servingContractId,
      )!;
      const blockIds: string[] = JSON.parse(new TextDecoder().decode(serving.bytes)).value
        .publication.material.descriptorBlockIds;
      expect(blockIds.length).toBeGreaterThan(0);
      for (const id of blockIds) {
        expect(result.intent.publicationPieceIds).toContain(id);
        const block = result.artifacts.find((artifact) => artifact.id === id)!;
        expect(hashCanonicalId("b3:", block.bytes)).toBe(id);
      }
      // A failed acceptance can retry materialization: every descriptor remains in the closure,
      // and unchanged issued bytes go through history's retained-artifact staging path.
      const retried = await builder.build(prepared);
      expect(retried.intent).toEqual(result.intent);
      for (const id of blockIds)
        expect(retried.artifacts.find((artifact) => artifact.id === id)!.bytes).toBe(
          result.artifacts.find((artifact) => artifact.id === id)!.bytes,
        );
    } finally {
      load.mockRestore();
      programStyle.mockRestore();
    }
  });

  it("publishes the accepted execution.reactiveJournal on the client revision only when on", async () => {
    const input = publicationInput();
    const load = vi
      .spyOn(frozenRuntime, "loadFrozenProjectRuntimeInputs")
      .mockResolvedValue(input.runtimeInputs);
    const programStyle = vi
      .spyOn(programStyles, "prepareProgramStylePublicationV1")
      .mockResolvedValue(undefined as never);
    try {
      const builder = createFinalProjectPublicationBuilderV2({
        authorities: async () => ({ styleAuthority: input.styleAuthority }) as never,
        installedRuntimeAuthority: {} as never,
        emit: vi.fn(),
      });
      const published = async (admissionConfiguration: object) => {
        const result = await builder.build({
          ...input,
          client: input.client.cold,
          clientPublication: input.client,
          prepared: { admissionConfiguration },
          ecosystemArtifacts: [],
          observeWork: vi.fn(),
        } as never);
        return result.artifacts
          .map((artifact) => new TextDecoder().decode(artifact.bytes))
          .filter((text) => text.includes('"reactiveJournal"'));
      };
      const on = await published({ reactiveJournal: true });
      expect(on.length).toBeGreaterThan(0);
      for (const text of on) expect(text).toContain('"reactiveJournal":true');
      expect(await published({})).toEqual([]);
    } finally {
      load.mockRestore();
      programStyle.mockRestore();
    }
  });

  it("publishes admitted island debug descriptors with their exact source bytes", async () => {
    const input = projectedPublicationInput(true);
    const admitted = decodeAcceptedServerArtifact(input.serverArtifact.bytes);
    const descriptors = admitted.assets!.flatMap((asset) => asset.clientDebugArtifacts ?? []);
    expect(descriptors).toHaveLength(2);
    expect(descriptors.every((descriptor) => !("bytes" in descriptor))).toBe(true);
    const publication = await prepareFinalBoundProjectPublicationV2(input);
    const debug = publication.material.files.filter((file) => file.role === "client-debug");
    expect(debug.map((file) => file.servedPath).sort()).toEqual(
      descriptors.map((row) => row.url).sort(),
    );
    expect(debug.find((file) => file.servedPath.includes("/sources/"))!.content).toBe(
      "export const CLIENT_ISLAND = 'selected';\r\n",
    );
  });

  it("refuses projected debug descriptors without their exact retained compiler bytes", async () => {
    const input = projectedPublicationInput(true);
    await expect(
      prepareFinalBoundProjectPublicationV2({
        ...input,
        client: { ...input.client, uiBrowserModules: [] },
      }),
    ).rejects.toThrow(/UI projection debug descriptors differ/);
    const island = input.client.uiBrowserModules![0]!;
    await expect(
      prepareFinalBoundProjectPublicationV2({
        ...input,
        client: {
          ...input.client,
          uiBrowserModules: [
            {
              ...island,
              debugArtifacts: island.debugArtifacts!.map((artifact) => ({
                ...artifact,
                bytes: encoder.encode("corrupt"),
              })),
            },
          ],
        },
      }),
    ).rejects.toThrow(/client debug artifact bytes differ/);
    const altered = withServerArtifact(input, (server) => ({
      ...server,
      assets: server.assets!.map((asset) => {
        if (asset.clientDebugArtifacts === undefined) return asset;
        return {
          ...asset,
          clientDebugArtifacts: asset.clientDebugArtifacts.map((descriptor) => ({
            ...descriptor,
            hash: `b3:${"e".repeat(32)}` as const,
          })),
        };
      }),
    }));
    await expect(prepareFinalBoundProjectPublicationV2(altered)).rejects.toThrow(
      /UI projection debug descriptors differ/,
    );
  });

  it("digests retained per-file descriptors and receipt rows to the bytes of a fresh serialization", async () => {
    const input = projectedPublicationInput();
    const first = await prepareFinalBoundProjectPublicationV2(input);
    const again = await prepareFinalBoundProjectPublicationV2(input);
    // Files kept across publications keep their receipt rows, and with them the retained text.
    const kept = again.material.files.filter(
      (file) => file.role !== "checkpoint-part" && first.material.files.includes(file),
    );
    expect(kept.length).toBeGreaterThan(1);
    const rowOf = (publication: typeof first, storageKey: string) =>
      publication.receipt.artifactDigests.find((row) => row.storageKey === storageKey);
    for (const file of kept)
      expect(rowOf(again, file.storageKey)).toBe(rowOf(first, file.storageKey));
    // Fresh copies carry no retained text: the generic serialization must give the same digests.
    const wire = JSON.parse(canonicalPublicationJson(again)) as typeof again;
    const descriptors = wire.material.files.map(({ content, ...file }) => ({
      ...file,
      byteLength:
        file.encoding === "utf8"
          ? Buffer.byteLength(content, "utf8")
          : Buffer.from(content, "base64").byteLength,
    }));
    // The material digest names the descriptor blocks: the descriptors grouped by their digest's
    // first byte, in storage key order, each block hashed as a delivery artifact.
    const hashJson = (value: unknown) =>
      hashCanonicalId("b3:", new TextEncoder().encode(canonicalPublicationJson(value)));
    const prefixes = new Map<number, typeof descriptors>();
    for (const file of descriptors) {
      const prefix = Number.parseInt(file.digest.slice(3, 5), 16);
      prefixes.set(prefix, [...(prefixes.get(prefix) ?? []), file]);
    }
    const descriptorBlockIds = [...prefixes]
      .sort(([left], [right]) => left - right)
      .map(([prefix, files]) =>
        hashJson({
          kind: "publication-descriptor-block-v2",
          revision: 1,
          value: {
            prefix,
            files: files.map((file) => [
              file.storageKey,
              file.servedPath === `/${file.storageKey}` ? null : file.servedPath,
              file.role,
              file.encoding,
              file.digest,
              file.byteLength,
            ]),
          },
        }),
      );
    expect(
      hashJson({
        versionId: wire.material.versionId,
        checkpointId: wire.material.checkpointId,
        descriptorBlockIds,
      }),
    ).toBe(again.material.publicationDigest);
  });

  it("keeps the files of unchanged UI pieces, whose bytes are detached copies, across publications", async () => {
    const base = projectedPublicationInput();
    const input = { ...base, client: { ...base.client, cold: undefined } };
    const pieces = (value: Awaited<ReturnType<typeof prepareFinalBoundProjectPublicationV2>>) =>
      value.material.files.filter((file) => file.role === "server-piece");
    const first = await prepareFinalBoundProjectPublicationV2(input);
    const again = await prepareFinalBoundProjectPublicationV2(input);
    expect(pieces(again).length).toBeGreaterThan(1);
    for (const file of pieces(again))
      expect(file).toBe(pieces(first).find((prior) => prior.digest === file.digest));
  });

  it("publishes only the admitted island module for SSR while retaining full gate identity", async () => {
    const base = projectedPublicationInput();
    const input = { ...base, client: { ...base.client, cold: undefined } };
    const publication = await prepareFinalBoundProjectPublicationV2(input);
    expect(publication.receipt.coldModule).toBeNull();
    const revision = JSON.parse(
      publication.material.files.find((file) => file.storageKey === "assets/client-revision.json")!
        .content,
    ) as Record<string, unknown>;
    expect(revision).toMatchObject({
      revision: 6,
      cold: null,
      deltas: [],
      removed: [],
      authoredImportTables: [],
      projectNamespaces: [],
    });
    const dataFile = (id: unknown) =>
      publication.material.files.find(
        (file) => file.digest === id && file.role === "browser-asset",
      )!;
    const plan = projectRevisionUiPlan(publication, revision.uiPlanDataDigest);
    expect(plan.entry.client).toBeNull();
    expect(revision.uiPlanDigest).toBe(atlas.uiPlanImageDigestV1(plan));
    expect(revision.uiPlanDataDigest).toBe(revision.uiPlanDigest);
    const planParts = atlas.uiPlanPartsV1(plan);
    for (const part of [planParts.index, ...planParts.rows]) {
      expect(dataFile(part.id).content).toBe(new TextDecoder().decode(part.bytes));
      expect(
        publication.material.files.find(
          (file) => file.role === "server-piece" && file.digest === part.id,
        )?.content,
      ).toBe(dataFile(part.id).content);
    }
    expect(revision).not.toHaveProperty("nativeDataBase64");
    expect(revision).not.toHaveProperty("uiPlan");
    expect(revision).not.toHaveProperty("signalPlan");
    expect(JSON.parse(dataFile(revision.signalPlanDigest).content)).toEqual(input.signalPlan);
    const native = decodeAcceptedServerArtifact(
      input.serverArtifact.bytes,
    ).nativeSolidDataOperations!;
    expect(revision.nativeDataDigest).toBe(atlas.nativeSolidDataOperationsEntryDigestV1(native));
    expect(dataFile(revision.nativeDataDigest).content).toBe(new TextDecoder().decode(native));
    for (const part of atlas.nativeSolidDataOperationsPiecesV1(native)) {
      expect(dataFile(part.id).servedPath).toBe(atlas.clientDataUrl(part.id));
      expect(dataFile(part.id).content).toBe(new TextDecoder().decode(part.bytes));
    }
    expect(publication.receipt.clientImageId).toBe(input.client.compilerExecutionId);
    const servedModules = publication.material.files.filter(
      (file) => file.role === "client-module",
    );
    expect(servedModules).toHaveLength(2);
    expect(servedModules.map((file) => file.content).join("\n")).toContain("CLIENT_ISLAND");
    expect(servedModules.map((file) => file.content).join("\n")).not.toMatch(
      /SERVER_ONLY_SECRET|SERVER_ONLY_DELTA/,
    );
    expect(servedModules.some((file) => file.servedPath === base.client.cold!.url)).toBe(false);
  });

  it("reuses the producer's admitted UI plan and checks cold plan parts once", async () => {
    const input = projectedPublicationInput();
    const expected = decodeUiArtifactV1(
      decodeAcceptedServerArtifact(input.serverArtifact.bytes).uiArtifact!,
    ).plan;
    const publication = await prepareFinalBoundProjectPublicationV2(input);
    const digest = atlas.uiPlanImageDigestV1(expected);
    const decode = vi.spyOn(atlas, "decodeUiPlanPartsV1");
    try {
      expect(projectRevisionUiPlan(publication, digest)).toBe(expected);
      expect(decode).not.toHaveBeenCalled();
      // Material without the producer's plan reads and checks the plan parts once.
      const cold = { material: { ...publication.material } };
      const plan = projectRevisionUiPlan(cold, digest);
      expect(plan).toEqual(expected);
      expect(decode).toHaveBeenCalledTimes(1);
      expect(projectRevisionUiPlan(cold, digest)).toBe(plan);
      expect(decode).toHaveBeenCalledTimes(1);
      const part = atlas.uiPlanPartsV1(expected).index;
      const external = {
        material: {
          ...cold.material,
          files: cold.material.files.map((file) =>
            file.role === "browser-asset" && file.digest === part.id
              ? { ...file, content: `${file.content} ` }
              : file,
          ),
        },
      };
      expect(() => projectRevisionUiPlan(external, digest)).toThrow();
      expect(decode).toHaveBeenCalledTimes(2);
    } finally {
      decode.mockRestore();
    }
  });

  it("resolves revision data by its exact browser file and refuses duplicate or missing qualifying files", async () => {
    const input = projectedPublicationInput();
    const digest = atlas.uiPlanImageDigestV1(
      decodeUiArtifactV1(decodeAcceptedServerArtifact(input.serverArtifact.bytes).uiArtifact!).plan,
    );
    const publication = await prepareFinalBoundProjectPublicationV2(input);
    const file = publication.material.files.find(
      (file) => file.role === "browser-asset" && file.digest === digest,
    )!;
    expect(
      publication.material.files.some(
        (piece) => piece.role === "server-piece" && piece.digest === file.digest,
      ),
    ).toBe(true);
    expect(projectRevisionDataFile(publication, file.digest)).toBe(file);
    expect(projectRevisionDataFile(publication, file.digest)).toBe(file);
    const lookup = (files: typeof publication.material.files) =>
      projectRevisionDataFile(
        {
          material: { ...publication.material, files },
        },
        file.digest,
      );
    expect(() => lookup([...publication.material.files, file])).toThrow(
      /data is missing or differs/,
    );
    const rest = publication.material.files.filter((candidate) => candidate !== file);
    expect(() => lookup(rest)).toThrow(/data is missing or differs/);
    for (const malformed of [
      { ...file, role: "client-data" as const },
      { ...file, encoding: "base64" as const },
      { ...file, servedPath: "/other.json" },
      { ...file, storageKey: "other.json" },
    ])
      expect(() => lookup([...rest, malformed])).toThrow(/data is missing or differs/);
    expect(() => projectRevisionDataFile(publication, "not-a-digest")).toThrow(
      /not a canonical digest/,
    );
  });

  it("omits client files only from the local host while retaining its native/UI execution closure", async () => {
    const input = projectedPublicationInput();
    const publication = await prepareFinalBoundProjectPublicationV2(input);
    const data = publication.material.files.filter(
      (file) =>
        file.role === "browser-asset" && file.servedPath === atlas.clientDataUrl(file.digest),
    );
    expect(data.length).toBeGreaterThan(3);
    const client = publication.material.files.filter(
      (file) =>
        file.role === "client-module" ||
        file.role === "client-data" ||
        file.role === "client-manifest" ||
        data.includes(file),
    );
    expect(new Set(client.map((file) => file.role))).toEqual(
      new Set(["client-module", "client-manifest", "browser-asset"]),
    );
    const paths = new Set(client.map((file) => file.storageKey));
    // An SSR publication's accepted artifact carries the UI plan's client modules itself.
    const acceptedPaths = new Set(
      (decodeAcceptedServerArtifact(input.serverArtifact.bytes).assets ?? []).map(
        (asset) => asset.path,
      ),
    );
    const selector = {
      head,
      acceptedRevisionId,
      acceptedRecordId: `aprr3_b3:${"e".repeat(32)}` as const,
    };
    const handoff = {
      activation: { publication, selector },
      candidateManifest: {
        publicationRef: publication.receipt.publicationRef,
        acceptedVersionId: publication.receipt.versionId,
        acceptedHead: head,
        acceptedRevisionId,
        acceptedRecordId: selector.acceptedRecordId,
      },
      processTenantId: "tenant",
      omitClientFiles: false,
      processModuleId: publication.receipt.versionId,
      canonicalShapes: canonicalShapesForPublishedProject(publication),
      publisher: createProductionHostActivationPublisher(),
      launch: { token: "1".repeat(32), generation: 1, manifestDigest: `b3:${"1".repeat(32)}` },
    };
    const standalone = await bindProductionHostActivationInput(handoff);
    expect(standalone.artifact).toEqual(productionHostSourceOnlyArtifact(publication, "tenant"));
    // The standalone host serves browsers itself: its image carries every client file.
    expect(
      standalone.artifact.assets!.filter((asset) => paths.has(asset.path)).map(({ path }) => path),
    ).toEqual(expect.arrayContaining([...paths]));
    expect(standalone.artifact.assets!.filter((asset) => paths.has(asset.path))).toHaveLength(
      paths.size,
    );
    const local = await bindProductionHostActivationInput({
      ...handoff,
      hostBase: new Set<string>(),
      omitClientFiles: true,
    });
    expect(local.artifact.assets!.map(({ path, contentId }) => ({ path, contentId }))).toEqual(
      standalone.artifact
        .assets!.filter((asset) => !paths.has(asset.path) || acceptedPaths.has(asset.path))
        .map(({ path, contentId }) => ({ path, contentId })),
    );
    // The local wire carries no client file: neither inline nor by id.
    const wire = JSON.parse(new TextDecoder().decode(local.artifactBytes)) as {
      readonly assets: readonly { readonly id: string; readonly path: string }[];
    };
    expect(wire.assets.length).toBeGreaterThan(0);
    expect(wire.assets.filter((asset) => paths.has(asset.path))).toEqual([]);
    expect(local.releaseImageId).not.toBe(standalone.releaseImageId);
    // A program activation names the image the local host loaded, not the standalone one.
    expect(await productionProgramServerSourceImage(publication, "tenant")).toEqual({
      releaseImageId: local.releaseImageId,
    });
    // The actual local wire resolves without client files. SSR/frame inputs retain
    // their independent accepted native/UI entries and owner pieces byte for byte.
    const content = new HostContent();
    const deployed = decodeIssuerProductionDeployArtifact(
      JSON.parse(new TextDecoder().decode(local.artifactBytes)),
      content,
      "local-revision",
    );
    const executionEntries = ({ assets: _assets, ...artifact }: VersionArtifact) =>
      serializeServedArtifactLayout(artifact).map((entry) => ({
        ...entry,
        bytes: Uint8Array.from(entry.bytes),
      }));
    expect(executionEntries(deployed)).toEqual(executionEntries(standalone.artifact));
    expect(decodeUiArtifactV1(deployed.uiArtifact!).plan).toEqual(
      decodeUiArtifactV1(standalone.artifact.uiArtifact!).plan,
    );
    expect(atlas.decodeNativeSolidDataOperations(deployed.nativeSolidDataOperations!)).toEqual(
      atlas.decodeNativeSolidDataOperations(standalone.artifact.nativeSolidDataOperations!),
    );
    // The gateway keeps the complete publication independently of the host's asset image.
    expect(local.publication).toBe(publication);
    expect(local.publication.material.files.filter((file) => paths.has(file.storageKey))).toEqual(
      client,
    );
  });

  it("serves an island publication's installed library closure", async () => {
    const input = projectedPublicationInput();
    const chunk = moduleOf("export const shared = 1;\n");
    const root = moduleOf(`export * from ${JSON.stringify(chunk.url)};\n`);
    const extra = moduleOf("export const serverOnly = true;\n");
    const lazy = moduleOf("export const chart = true;\n");
    const registration = moduleOf(`export const lazy = ${JSON.stringify(lazy.url)};\n`);
    const partition = `b3:${"e".repeat(32)}` as const;
    const preload = (modules: readonly ReturnType<typeof moduleOf>[]) =>
      libraryLinkPreloadLine(modules.map(({ url, hash }) => ({ url, hash })));
    const link = moduleOf(
      ecosystemLibraryIdsHeader({ extra: extra.hash, lib: root.hash }) +
        libraryLinkLine({ partition }) +
        preload([chunk, root, extra, registration]) +
        `import ${JSON.stringify(registration.url)};\n` +
        libraryLinkExports([extra.url, root.url]),
    );
    const selected = moduleOf(
      ecosystemLibraryIdsHeader({ lib: root.hash }) +
        libraryLinkLine({ partition }) +
        preload([chunk, root, registration]) +
        `import ${JSON.stringify(registration.url)};\n` +
        libraryLinkExports([root.url]),
    );
    const ecosystemIdentity = Object.freeze({
      revision: 1 as const,
      ecosystemCandidateDigest: `b3:${"c".repeat(32)}` as const,
      installedGraphIdentity: input.runtimeInputs.installedGraphIdentity,
      sortedRequestedSpecifiers: ["extra", "lib"],
      baseClientLibraryHash: input.client.library.hash as `b3:${string}`,
      ecosystemModuleHash: link.hash,
      ecosystemModuleUrl: link.url,
    });
    const projected = withServerArtifact(input, (server) => {
      const artifact = decodeUiArtifactV1(server.uiArtifact!);
      const plan = admitUiPlanV1({
        ...artifact.plan,
        modules: [
          ...artifact.plan.modules,
          { entryKey: `assets/${selected.url.slice(1)}`, digest: selected.hash, side: "client" },
        ],
      });
      return {
        ...server,
        uiArtifact: encodeUiArtifactV1({ ...artifact, plan }),
        assets: [
          ...server.assets!,
          {
            path: selected.url.slice(1),
            contentType: "text/javascript",
            bytesBase64: Buffer.from(selected.bytes).toString("base64"),
            contentId: hashCanonicalId("b3:", selected.bytes),
          },
        ],
      };
    });
    const linked = {
      ...projected,
      client: { ...input.client, ecosystem: link, ecosystemIdentity },
      libraryModules: [chunk, root, extra, lazy, registration],
    };
    const publication = await prepareFinalBoundProjectPublicationV2(linked);
    const served = publication.material.files
      .filter((file) => file.role === "client-module")
      .map((file) => file.servedPath);
    expect(served).toEqual(
      expect.arrayContaining([link.url, selected.url, root.url, chunk.url, lazy.url, extra.url]),
    );
    const revision = JSON.parse(
      publication.material.files.find((file) => file.servedPath === "/assets/client-revision.json")!
        .content,
    );
    expect(revision.library).toEqual([
      { url: input.client.library.url, hash: input.client.library.hash },
      { url: selected.url, hash: selected.hash },
    ]);
    expect(publication.receipt.compilerInputs.ecosystemModuleHash).toBe(link.hash);
    expect(projectLibraryPreloads(publication)).toEqual(
      [input.client.library.url, selected.url, root.url, chunk.url, registration.url].sort(),
    );
    const csrInput = {
      ...publicationInput(),
      client: { ...publicationInput().client, ecosystem: link, ecosystemIdentity },
      libraryModules: linked.libraryModules,
    };
    const csr = await prepareFinalBoundProjectPublicationV2(csrInput);
    expect(projectLibraryPreloads(csr)).toEqual(
      [
        csrInput.client.library.url,
        link.url,
        root.url,
        chunk.url,
        extra.url,
        registration.url,
      ].sort(),
    );
    expect(projectLibraryPreloads(csr)).not.toContain(lazy.url);
    // Bytes a session derivation bound to their identity publish one file that later publications reuse.
    for (const module of linked.libraryModules) bindContentIdToBytes(module.bytes, module.hash);
    const fileAt = (value: typeof publication, url: string) =>
      value.material.files.find((file) => file.servedPath === url);
    const first = await prepareFinalBoundProjectPublicationV2(linked);
    expect(fileAt(await prepareFinalBoundProjectPublicationV2(linked), chunk.url)).toBe(
      fileAt(first, chunk.url),
    );
    expect(fileAt(first, chunk.url)).toEqual(fileAt(publication, chunk.url));
    // Bytes no session derivation bound to their identity are hashed and refused when they differ.
    const forged = Object.freeze({
      ...chunk,
      bytes: new TextEncoder().encode("export const shared = 2;\n"),
    });
    await expect(
      prepareFinalBoundProjectPublicationV2({
        ...linked,
        libraryModules: [forged, root, extra, lazy, registration],
      }),
    ).rejects.toThrow("installed library module bytes differ from their identity");
  });

  it("reuses a verified island module only while its accepted asset is unchanged", async () => {
    const input = projectedPublicationInput();
    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    const counted = async <T>(run: () => Promise<T>): Promise<T> => {
      counts.clear();
      global.__karstWorkSinkV1 = {
        count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
        span: () => undefined,
        mark: () => undefined,
      };
      try {
        return await run();
      } finally {
        delete global.__karstWorkSinkV1;
      }
    };
    const first = await prepareFinalBoundProjectPublicationV2(input);
    const modules = first.material.files.filter((file) => file.role === "client-module");
    const second = await counted(() => prepareFinalBoundProjectPublicationV2(input));
    expect(counts.get("project-service.ui-client-module-verify")).toBeUndefined();
    // A prepared publication is projected once; preparing owns it without projecting again.
    expect(counts.get("project-service.ui-client-module-verify.reused")).toBe(modules.length);
    expect(second.material.files.filter((file) => file.role === "client-module")).toEqual(modules);
    // Other bytes under the same module path carry another content id, and refuse.
    const other = Buffer.from("export const CLIENT_ISLAND = 'other';\n");
    const altered = withServerArtifact(input, (server) => ({
      ...server,
      assets: server.assets!.map((asset) =>
        !asset.path.startsWith("m/") ||
        !Buffer.from(asset.bytesBase64, "base64").includes("CLIENT_ISLAND")
          ? asset
          : {
              ...asset,
              bytesBase64: other.toString("base64"),
              contentId: hashCanonicalId("b3:", other),
            },
      ),
    }));
    await expect(counted(() => prepareFinalBoundProjectPublicationV2(altered))).rejects.toThrow(
      "UI plan client module differs from its accepted asset id",
    );
    expect(counts.get("project-service.ui-client-module-verify.reused")).toBe(modules.length - 1);
  });

  it("admits a release library module an authored import() names; cold and delta modules stay project-built", async () => {
    const input = projectedPublicationInput();
    const library = moduleOf("export const releaseLibrary = true;\n");
    const release = Object.freeze({ ...library, url: releaseModuleUrl(library.hash) });
    await expect(
      prepareFinalBoundProjectPublicationV2({
        ...input,
        client: { ...input.client, dynamicModules: [release] },
      }),
    ).resolves.toBeDefined();
    const cold = input.client.cold!;
    const delta = [...input.client.deltas.values()][0]!;
    for (const client of [
      { ...input.client, cold: { ...cold, url: releaseModuleUrl(cold.hash) } },
      {
        ...input.client,
        deltas: new Map([["src/app.tsx#default", { ...delta, url: releaseModuleUrl(delta.hash) }]]),
      },
    ]) {
      await expect(prepareFinalBoundProjectPublicationV2({ ...input, client })).rejects.toThrow(
        "private client authority bytes differ from their accepted identity",
      );
    }
  });

  it("prepares each publication of an edit sequence and refuses a public file on a host-owned path", async () => {
    const lazy = moduleOf("export const lazy = 1;\n");
    const withAdditions = (
      input: Parameters<typeof prepareFinalBoundProjectPublicationV2>[0],
      publicPath = "public/logo.png",
    ) => {
      const saved = (input.facts.assets as unknown as { saved: readonly { path: string }[] }).saved;
      return {
        ...input,
        client: { ...input.client, dynamicModules: [lazy] },
        facts: {
          ...input.facts,
          assets: { ...input.facts.assets, saved: [{ ...saved[0]!, path: publicPath }, ...saved] },
        },
      } as unknown as typeof input;
    };
    // A public file the verifier would read as a compiled style asset is refused, not owned.
    await expect(
      prepareFinalBoundProjectPublicationV2(
        withAdditions(publicationInput(), "public/__karst/style/x.png"),
      ),
    ).rejects.toThrow("public project asset is served under a host-owned path");
    const edits = [
      publicationInput(),
      withAdditions(publicationInput()),
      // The asset mount serves `/assets/*` itself.
      withAdditions(publicationInput(), "public/assets/logo.png"),
      withAdditions(
        publicationInput(fixture("export const changed = 1;\n", { css: ".hero{color:red}\n" })),
      ),
      publicationInput(fixture(), successorTarget()),
      projectedPublicationInput(true),
      projectedPublicationInput(false, "/next"),
    ];
    const roles = new Set<string>();
    for (const input of edits) {
      const prepared = await prepareFinalBoundProjectPublicationV2(input);
      for (const file of prepared.material.files) roles.add(file.role);
    }
    expect([...roles].sort()).toEqual(
      expect.arrayContaining([
        "browser-asset",
        "checkpoint-part",
        "client-debug",
        "client-manifest",
        "client-module",
        "server-artifact",
      ]),
    );
  });

  it("lists each build over the last one as a fresh process lists it cold (warm = cold)", async () => {
    // A build sorts, checks and blocks only the files the last build lacks; the result must be
    // the publication, digests and serving contract a process with no last build produces.
    const lazy = moduleOf("export const lazy = 1;\n");
    const renamedLazy = moduleOf("export const lazy = 2;\n");
    type Input = Parameters<typeof prepareFinalBoundProjectPublicationV2>[0];
    const shaped = (
      input: Input,
      shape: { readonly modules?: readonly (typeof lazy)[]; readonly publicPath?: string },
    ): Input => {
      const saved = (input.facts.assets as unknown as { saved: readonly { path: string }[] }).saved;
      return {
        ...input,
        client: { ...input.client, dynamicModules: shape.modules ?? [] },
        facts: {
          ...input.facts,
          assets: {
            ...input.facts.assets,
            saved:
              shape.publicPath === undefined
                ? saved
                : [{ ...saved[0]!, path: shape.publicPath }, ...saved],
          },
        },
      } as unknown as Input;
    };
    const changed = fixture("export const changed = 1;\n");
    const steps: readonly { readonly name: string; readonly input: Input; refused?: string }[] = [
      { name: "first", input: publicationInput() },
      { name: "module changed", input: publicationInput(changed) },
      { name: "module added", input: shaped(publicationInput(changed), { modules: [lazy] }) },
      {
        name: "module renamed",
        input: shaped(publicationInput(changed), { modules: [renamedLazy] }),
      },
      { name: "module removed", input: publicationInput(changed) },
      {
        name: "asset added",
        input: shaped(publicationInput(changed), { publicPath: "public/logo.png" }),
      },
      {
        name: "asset renamed",
        input: shaped(publicationInput(changed), { publicPath: "public/brand.png" }),
      },
      {
        name: "asset changed",
        input: publicationInput(fixture("export const changed = 1;\n", { css: ".a{color:red}\n" })),
      },
      {
        name: "refused",
        input: shaped(publicationInput(), { publicPath: "public/__karst/style/x.png" }),
        refused: "public project asset is served under a host-owned path",
      },
      { name: "after a refusal", input: publicationInput(fixture(), successorTarget()) },
      // Built and never served: the next build lists over it all the same.
      { name: "superseded", input: projectedPublicationInput(true) },
      { name: "after a superseded build", input: projectedPublicationInput(false, "/next") },
    ];
    const contractOf = async (
      store: Pick<
        typeof import("../src/publication-store.js"),
        "projectBrowserShellRuntimeArtifact" | "projectServingContractArtifact"
      >,
      publication: Awaited<ReturnType<typeof prepareFinalBoundProjectPublicationV2>>,
    ) =>
      store.projectServingContractArtifact(
        {
          publication,
          projectId: publication.receipt.projectId,
          clientArtifactId: publication.receipt.clientImageId,
          serverArtifactId: publication.material.files.find(
            (file) => file.role === "server-artifact",
          )!.digest,
          browserShellRuntimeId: (await store.projectBrowserShellRuntimeArtifact(publication))
            .contentId,
          styleArtifactId:
            publication.receipt.stylesheetGraph.selectedEntries.length === 0
              ? null
              : publication.receipt.stylesheetGraph.artifactId,
        },
        new Set(),
      );
    for (const step of steps) {
      if (step.refused !== undefined) {
        await expect(prepareFinalBoundProjectPublicationV2(step.input)).rejects.toThrow(
          step.refused,
        );
        continue;
      }
      const counts = new Map<string, number>();
      const global = globalThis as { __karstWorkSinkV1?: unknown };
      const previousSink = global.__karstWorkSinkV1;
      global.__karstWorkSinkV1 = {
        count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
        span: () => undefined,
        mark: () => undefined,
      };
      let warm: Awaited<ReturnType<typeof prepareFinalBoundProjectPublicationV2>>;
      try {
        warm = await prepareFinalBoundProjectPublicationV2(step.input);
      } finally {
        global.__karstWorkSinkV1 = previousSink;
      }
      // Every build after the first lists over the last one.
      if (step !== steps[0])
        expect(counts.get("project-service.publication-files.listed-over-basis"), step.name).toBe(
          1,
        );
      const warmContract = await contractOf(
        { projectBrowserShellRuntimeArtifact, projectServingContractArtifact },
        warm,
      );
      vi.resetModules();
      const cold = await import("../src/publication-store.js");
      // A fresh process reads the server artifact from its pieces, as history hands them over.
      const built = await cold.prepareFinalBoundProjectPublicationV2({
        ...step.input,
        serverArtifactPieces: acceptedServerArtifactPiecesOf(step.input.serverArtifact.bytes),
      });
      expect(canonicalPublicationJson(warm), step.name).toBe(canonicalPublicationJson(built));
      const coldContract = await contractOf(cold, built);
      expect(warmContract.contentId, step.name).toBe(coldContract.contentId);
      expect(
        warmContract.pieces.map((piece) => piece.id),
        step.name,
      ).toEqual(coldContract.pieces.map((piece) => piece.id));
    }
  });

  it("refuses over a basis what it refuses cold: a colliding key or served path, a file listed twice", async () => {
    // Every lane runs the reuse assert, whose cold listing would refuse these lists itself; with it
    // off, only the listing over the basis stands between them and a publication.
    vi.stubEnv("KARST_REUSE_ASSERT", "");
    try {
      const { files } = (await prepareFinalBoundProjectPublicationV2(publicationInput())).material;
      const holder = {};
      listedPublicationFiles(files, holder);
      const module = files.find((file) => file.role === "client-module")!;
      const lists = [
        // An equal file under a key the basis holds.
        {
          built: [...files, Object.freeze({ ...module })],
          refusal: "material files must be unique and sorted by storageKey",
        },
        // Another key served at a path the basis serves.
        {
          built: [...files, Object.freeze({ ...module, storageKey: "m/collides.js" })],
          refusal: "material served paths must be unique",
        },
        {
          built: [...files, module],
          refusal: "material files must be unique and sorted by storageKey",
        },
      ];
      for (const { built, refusal } of lists)
        expect(() => listedPublicationFiles(built, holder)).toThrow(refusal);
      // The refusals left the basis as it was: the list it holds is listed over it again.
      expect(listedPublicationFiles(files, holder).files).toEqual(files);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("binds module assets to the plan digest by content id, issued or stored", async () => {
    const input = projectedPublicationInput();
    // Module bytes, admitted under their own content id, that differ from the plan digest their path names.
    const other = Buffer.from("export const CLIENT_ISLAND = 'issued';\n");
    const misnamed = decodeAcceptedServerArtifact(
      withServerArtifact(input, (server) => ({
        ...server,
        assets: server.assets!.map((asset) =>
          !asset.path.startsWith("m/") ||
          !Buffer.from(asset.bytesBase64, "base64").includes("CLIENT_ISLAND")
            ? asset
            : {
                ...asset,
                bytesBase64: other.toString("base64"),
                contentId: hashCanonicalId("b3:", other),
              },
        ),
      })).serverArtifact.bytes,
    );
    // Encoding admitted the bytes against their contentId; the id compare refuses in both modes.
    await expect(projectedUiBrowserPublication(misnamed)).rejects.toThrow(
      "UI plan client module differs from its accepted asset id",
    );
    await expect(projectedUiBrowserPublication(misnamed, true)).rejects.toThrow(
      "UI plan client module differs from its accepted asset id",
    );
    // The unaltered artifact projects in both modes.
    const intact = decodeAcceptedServerArtifact(
      withServerArtifact(input, (server) => server).serverArtifact.bytes,
    );
    await expect(projectedUiBrowserPublication(intact)).resolves.not.toBeNull();
    await expect(projectedUiBrowserPublication(intact, true)).resolves.not.toBeNull();
  });

  it("keeps whole-root hydration when the UI plan has a client entry", async () => {
    const input = projectedPublicationInput();
    const clientRoot = withServerArtifact(input, (server) => {
      const ui = decodeUiArtifactV1(server.uiArtifact!);
      const clientModule = ui.plan.modules.find(
        (module) => module.side === "client" && module.digest !== input.client.library.hash,
      )!;
      const plan = admitUiPlanV1({
        ...ui.plan,
        entry: {
          ...ui.plan.entry,
          client: {
            entryKey: clientModule.entryKey,
            exportName: "default",
            declarationSlot: ui.plan.entry.server.declarationSlot,
          },
        },
      });
      return { ...server, uiArtifact: encodeUiArtifactV1({ ...ui, plan }) };
    });
    const publication = await prepareFinalBoundProjectPublicationV2(clientRoot);
    const revision = JSON.parse(
      publication.material.files.find((file) => file.storageKey === "assets/client-revision.json")!
        .content,
    ) as Record<string, unknown>;
    expect(revision).toMatchObject({
      revision: 9,
      cold: { url: clientRoot.client.cold!.url, hash: clientRoot.client.cold!.hash },
    });
    expect(
      publication.material.files.some((file) => file.servedPath === clientRoot.client.cold!.url),
    ).toBe(true);
    // The whole root's server identity table is a content-addressed data file the manifest names.
    const server = decodeAcceptedServerArtifact(clientRoot.serverArtifact.bytes);
    const expected = atlas.nativeServerIdentitiesV1(
      atlas.decodeNativeSolidDataOperations(server.nativeSolidDataOperations!),
    );
    const ref = revision.serverIdentities as { url: string; hash: string };
    expect(ref.url).toBe(atlas.clientDataUrl(ref.hash));
    const identities = publication.material.files.find((file) => file.servedPath === ref.url)!;
    expect(identities).toMatchObject({ role: "browser-asset", digest: ref.hash });
    expect(JSON.parse(identities.content)).toEqual(JSON.parse(JSON.stringify(expected)));
  });

  it("refuses a client-owned root whose full cold would expose server-only UI", async () => {
    const input = projectedPublicationInput();
    const candidate = withServerArtifact(input, (server) => {
      const ui = decodeUiArtifactV1(server.uiArtifact!);
      const hiddenRef = {
        container: { kind: "module", modulePath: "src/Hidden.tsx" },
        siteId: "s0",
      };
      const row = {
        kind: "declaration",
        nfKind: "ComponentDecl",
        ref: hiddenRef,
        sourceParent: null,
        occurrencePath: [{ parentKind: "Module", role: "statement", index: 0 }],
        contentId: hashCanonicalId("b3:", encoder.encode("Hidden")),
        span: { start: 0, end: 10 },
        declarations: [{ scope: "module", modulePath: "src/Hidden.tsx", localName: "Hidden" }],
      } as never;
      const sourceRoster = authoredSiteRoster({ revision: 1, head, rows: [row] });
      const clientModule = ui.plan.modules.find(
        (module) => module.side === "client" && module.digest !== input.client.library.hash,
      )!;
      const plan = admitUiPlanV1({
        ...ui.plan,
        sourceRosterId: sourceRoster.rosterId,
        entry: {
          ...ui.plan.entry,
          client: {
            entryKey: clientModule.entryKey,
            exportName: "default",
            declarationSlot: ui.plan.entry.server.declarationSlot,
          },
        },
        sites: [
          {
            site: hiddenRef,
            placement: "server",
            initial: "ssr",
            server: {
              entryKey: "uiModules/root.js",
              exportName: "default",
              declarationSlot: "src/Hidden.tsx#Hidden",
            },
            client: null,
            errorOwner: null,
            recovery: "authored-error",
            queryUseSiteIds: [],
            reasons: [],
          },
        ],
      });
      return { ...server, uiArtifact: encodeUiArtifactV1({ ...ui, sourceRoster, plan }) };
    });
    await expect(prepareFinalBoundProjectPublicationV2(candidate)).rejects.toThrow(
      /client-owned root publication contains unprojected server UI/,
    );
  });

  it("refuses missing, unselected, or altered projected browser assets", async () => {
    const input = projectedPublicationInput();
    const asset = decodeAcceptedServerArtifact(input.serverArtifact.bytes).assets![0]!;
    const altered = [
      withServerArtifact(input, (server) => ({ ...server, assets: server.assets!.slice(1) })),
      withServerArtifact(input, (server) => ({
        ...server,
        assets: [...server.assets!, { ...asset, path: "m/b3-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.js" }],
      })),
      withServerArtifact(input, (server) => ({
        ...server,
        assets: [
          {
            ...asset,
            bytesBase64: Buffer.from("altered").toString("base64"),
            contentId: hashCanonicalId("b3:", Buffer.from("altered")),
          },
          server.assets![1]!,
        ],
      })),
    ];
    for (const candidate of altered) {
      await expect(prepareFinalBoundProjectPublicationV2(candidate)).rejects.toThrow(
        /UI plan client module|outside the browser projection/,
      );
    }
  });

  it("retains the complete delta module bytes in a revision-7 manifest", async () => {
    const input = publicationInput();
    const slot = "src/app.tsx#default";
    const delta = moduleOf(
      "export default client => client._$define('src/app.tsx#default', () => 'delta');\n",
    );
    const publication = await prepareFinalBoundProjectPublicationV2({
      ...input,
      client: { ...input.client, deltas: new Map([[slot, delta]]) },
    });
    const manifestFile = publication.material.files.find(
      (file) => file.storageKey === "assets/client-revision.json",
    );
    if (manifestFile === undefined) throw new Error("missing retained client manifest");
    expect(JSON.parse(manifestFile.content)).toMatchObject({
      revision: 9,
      predecessorImageId: null,
      deltas: [{ slot, hash: delta.hash, url: delta.url }],
      removed: [],
    });
    expect(publication.material.files.find((file) => file.servedPath === delta.url)?.content).toBe(
      new TextDecoder().decode(delta.bytes),
    );
  });

  it("publishes a whole-root successor whose client image equals its predecessor's", async () => {
    // A server body edit leaves the client image unchanged: B names A's image as its own and its
    // predecessor, and differs from A only in release data such as its server identity table.
    const value = fixture();
    const image = asReleaseImageId(value.cold.hash);
    const publication = await prepareFinalBoundProjectPublicationV2(
      publicationInput(value, successorTarget(), image),
    );
    const manifestFile = publication.material.files.find(
      (file) => file.storageKey === "assets/client-revision.json",
    );
    if (manifestFile === undefined) throw new Error("missing retained client manifest");
    const manifest = JSON.parse(manifestFile.content) as {
      revision: number;
      compilerExecutionId: string;
      predecessorImageId: string;
      applicationPlan: { imageId: string; predecessorImageId: string };
    };
    expect(manifest.revision).toBe(9);
    expect(manifest.predecessorImageId).toBe(image);
    expect(manifest.applicationPlan).toMatchObject({ imageId: image, predecessorImageId: image });
    expect(manifest.compilerExecutionId).toBe(image);
  });

  it("drops a retained text file no publication build used in the last 4", async () => {
    const reusedBytes = async () => {
      const counts = new Map<string, number>();
      const scope = globalThis as { __karstWorkSinkV1?: unknown };
      scope.__karstWorkSinkV1 = {
        count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
        span() {},
        mark() {},
      };
      try {
        const publication = await prepareFinalBoundProjectPublicationV2(
          publicationInput(fixture()),
        );
        return {
          publication,
          reused: counts.get("project-service.published-file-hash.reused-bytes") ?? 0,
        };
      } finally {
        delete scope.__karstWorkSinkV1;
      }
    };
    const first = await prepareFinalBoundProjectPublicationV2(publicationInput(fixture()));
    const successor = () =>
      prepareFinalBoundProjectPublicationV2(publicationInput(fixture("// successor\n")));
    // Returning after one successor build reuses each retained file of the revision.
    await successor();
    const returned = await reusedBytes();
    // After 3 more builds its content-addressed files are still retained.
    for (let build = 0; build < 3; build += 1) await successor();
    const kept = await reusedBytes();
    expect(kept.reused).toBe(returned.reused);
    expect(canonicalPublicationJson(kept.publication)).toBe(canonicalPublicationJson(first));
    // 4 successor builds drop them: the revision's next build makes them again, and the
    // publication equals one that reused them.
    for (let build = 0; build < 4; build += 1) await successor();
    const rebuilt = await reusedBytes();
    expect(rebuilt.reused).toBeLessThan(returned.reused);
    expect(canonicalPublicationJson(rebuilt.publication)).toBe(canonicalPublicationJson(first));
  });

  it("reuses the digest of a text file whose content equals its storage key's newest file", async () => {
    // A successor build from equal inputs: every text file's content equals its predecessor's, so
    // no text is hashed again, and the publication is byte-identical to a fresh build.
    const first = await prepareFinalBoundProjectPublicationV2(publicationInput(fixture()));
    const counts = new Map<string, number>();
    const scope = globalThis as { __karstWorkSinkV1?: unknown };
    scope.__karstWorkSinkV1 = {
      count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span() {},
      mark() {},
    };
    let second: Awaited<ReturnType<typeof prepareFinalBoundProjectPublicationV2>>;
    try {
      second = await prepareFinalBoundProjectPublicationV2(publicationInput(fixture()));
    } finally {
      delete scope.__karstWorkSinkV1;
    }
    expect(canonicalPublicationJson(second)).toBe(canonicalPublicationJson(first));
    expect(counts.get("project-service.published-file-hash.bytes") ?? 0).toBe(0);
    expect(counts.get("project-service.published-file-hash.reused-bytes")).toBeGreaterThan(0);
    // A changed file is hashed: its digest names its new bytes.
    const changed = await prepareFinalBoundProjectPublicationV2(
      publicationInput(fixture("// changed\n")),
    );
    const files = (publication: typeof first) =>
      new Map(publication.material.files.map((file) => [file.storageKey, file]));
    const before = files(first);
    let rehashed = 0;
    for (const file of changed.material.files) {
      if (file.encoding !== "utf8") continue;
      expect(file.digest).toBe(hashCanonicalId("b3:", new TextEncoder().encode(file.content)));
      if (before.get(file.storageKey)?.content !== file.content) rehashed += 1;
    }
    expect(rehashed).toBeGreaterThan(0);
  });

  describe("interpreted client data", () => {
    const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
    const unitBytes = json({ abi: "unit", n: 1 });
    const unit = { id: atlas.nfUnitIdOf(unitBytes), bytes: unitBytes };
    const otherUnitBytes = json({ abi: "unit", n: 2 });
    const otherUnit = { id: atlas.nfUnitIdOf(otherUnitBytes), bytes: otherUnitBytes };
    const recordBytes = json({ abi: "record", units: [unit.id] });
    const record = { id: atlas.nfRecordIdOf(recordBytes), bytes: recordBytes };
    const otherRecordBytes = json({ abi: "record", units: [unit.id, otherUnit.id] });
    const otherRecord = {
      id: atlas.nfRecordIdOf(otherRecordBytes),
      bytes: otherRecordBytes,
    };

    it("publishes units and the record as client-data files named by the manifest", async () => {
      const input = publicationInput();
      const publication = await prepareFinalBoundProjectPublicationV2({
        ...input,
        interpreted: { recordId: record.id, artifacts: [unit, record, unit] },
      });
      const data = publication.material.files.filter((file) => file.role === "client-data");
      expect(data.map((file) => file.servedPath).sort()).toEqual(
        [atlas.clientDataUrl(unit.id), atlas.clientDataUrl(record.id)].sort(),
      );
      expect(data.every((file) => file.storageKey === file.servedPath.slice(1))).toBe(true);
      expect(
        Buffer.from(projectClientDataBytes(publication, unit.id)!).equals(Buffer.from(unit.bytes)),
      ).toBe(true);
      expect(projectClientDataBytes(publication, otherUnit.id)).toBeUndefined();
      expect(projectClientDataBytes(publication, "not-an-id")).toBeUndefined();
      const manifestFile = publication.material.files.find(
        (file) => file.storageKey === "assets/client-revision.json",
      )!;
      expect(JSON.parse(manifestFile.content).interpreted).toEqual({
        record: { url: atlas.clientDataUrl(record.id), hash: record.id },
      });
      const plain = await prepareFinalBoundProjectPublicationV2(publicationInput());
      expect(plain.material.files.some((file) => file.role === "client-data")).toBe(false);
      expect(
        JSON.parse(
          plain.material.files.find((file) => file.storageKey === "assets/client-revision.json")!
            .content,
        ),
      ).not.toHaveProperty("interpreted");
    });

    it("refuses data that is not the stated unit or record id, under a non-canonical id, or without the record", async () => {
      const input = publicationInput();
      const publish = (interpreted: NonNullable<typeof input.interpreted>) =>
        prepareFinalBoundProjectPublicationV2({ ...input, interpreted });
      // Bytes bound to another id are hashed, never taken as issued under this one.
      await expect(
        publish({
          recordId: record.id,
          artifacts: [record, { id: unit.id, bytes: otherUnit.bytes }],
        }),
      ).rejects.toThrow(/differ from their unit, NF record or record part id/);
      await expect(
        publish({
          recordId: record.id,
          artifacts: [{ id: record.id, bytes: otherRecord.bytes }, unit],
        }),
      ).rejects.toThrow(/differ from their unit, NF record or record part id/);
      await expect(
        publish({
          recordId: record.id,
          artifacts: [{ id: "b3:short", bytes: unit.bytes }, record],
        }),
      ).rejects.toThrow(/canonical b3 id/);
      await expect(publish({ recordId: record.id, artifacts: [unit] })).rejects.toThrow(
        /record is absent/,
      );
    });

    // The arrays this process hashed to their ids are not hashed again when published; a
    // copy (no provenance) is.
    it("hashes no issuer data when publishing, and hashes copied data", async () => {
      const input = publicationInput();
      const counts = new Map<string, number>();
      const hashed = () => [
        counts.get("program.nf-unit-id.bytes") ?? 0,
        counts.get("program.nf-record-id.bytes") ?? 0,
      ];
      const global = globalThis as { __karstWorkSinkV1?: unknown };
      const previous = global.__karstWorkSinkV1;
      global.__karstWorkSinkV1 = {
        count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
        span: () => undefined,
        mark: () => undefined,
      };
      try {
        const publication = await prepareFinalBoundProjectPublicationV2({
          ...input,
          interpreted: { recordId: record.id, artifacts: [unit, record] },
        });
        expect(projectClientNfData(publication, record.id, "record")).toMatchObject({
          kind: "record",
        });
        expect(projectClientNfData(publication, unit.id, "unit")).toMatchObject({
          kind: "unit",
        });
        expect(projectClientNfData(publication, unit.id, "record")).toMatchObject({
          kind: "unit",
        });
        expect(hashed()).toEqual([0, 0]);

        // A later publication of the same issuer arrays reuses their files: no decode, encode or
        // content hash per edit for unchanged units.
        counts.clear();
        const again = await prepareFinalBoundProjectPublicationV2({
          ...input,
          interpreted: { recordId: record.id, artifacts: [unit, record] },
        });
        expect(counts.get("project-service.published-data-file.reused")).toBe(2);
        const data = (value: typeof publication) =>
          value.material.files.filter((file) => file.role === "client-data");
        for (const file of data(again))
          expect(file).toBe(data(publication).find((prior) => prior.digest === file.digest));

        counts.clear();
        await prepareFinalBoundProjectPublicationV2({
          ...input,
          interpreted: {
            recordId: record.id,
            artifacts: [
              { id: unit.id, bytes: Uint8Array.from(unit.bytes) },
              { id: record.id, bytes: Uint8Array.from(record.bytes) },
            ],
          },
        });
        // Copies are hashed against their ids; once bound, they take the retained files.
        expect(hashed()).toEqual([unit.bytes.byteLength, record.bytes.byteLength]);
        expect(counts.get("project-service.published-data-file.reused")).toBe(2);
      } finally {
        global.__karstWorkSinkV1 = previous;
      }
    });

    it("publishes any record beside one cold module: the module does not name the record", async () => {
      // The compiler execution id (the client image id) commits the record; the cold module's bytes
      // do not, so two records publish with one cold module.
      const published = await Promise.all(
        [record, otherRecord].map((value) =>
          prepareFinalBoundProjectPublicationV2({
            ...publicationInput(),
            interpreted: { recordId: value.id, artifacts: [unit, otherUnit, value] },
          }),
        ),
      );
      expect(published[0]!.receipt.coldModule).toEqual(published[1]!.receipt.coldModule);
      const records = published.map((publication) =>
        publication.material.files
          .filter((file) => file.role === "client-data")
          .map((file) => file.servedPath),
      );
      expect(records[0]).toContain(atlas.clientDataUrl(record.id));
      expect(records[1]).toContain(atlas.clientDataUrl(otherRecord.id));
    });

    it("publishes interpreted server data unserved and carries interpreted data by id through the serving contract", async () => {
      const serverUnitBytes = json({ abi: "unit", projection: "server" });
      const serverUnit = { id: atlas.nfUnitIdOf(serverUnitBytes), bytes: serverUnitBytes };
      const serverRecordBytes = json({
        abi: "record",
        projection: "server",
        units: [serverUnit.id],
      });
      const serverRecord = {
        id: atlas.nfRecordIdOf(serverRecordBytes),
        bytes: serverRecordBytes,
      };
      const value = fixture();
      const base = withServerArtifact(publicationInput(value), (server) => ({
        ...server,
        serverRecordId: serverRecord.id,
        environmentNames: [],
      }));
      const input = {
        ...base,
        interpreted: { recordId: record.id, artifacts: [unit, record] },
        serverInterpreted: { recordId: serverRecord.id, artifacts: [serverUnit, serverRecord] },
      };
      await expect(
        prepareFinalBoundProjectPublicationV2({ ...input, serverInterpreted: undefined }),
      ).rejects.toThrow(/does not carry/);
      await expect(
        prepareFinalBoundProjectPublicationV2({
          ...input,
          serverInterpreted: { recordId: record.id, artifacts: [record] },
        }),
      ).rejects.toThrow(/another record/);
      const publication = await prepareFinalBoundProjectPublicationV2(input);
      const serverData = publication.material.files.filter((file) => file.role === "server-data");
      expect(serverData.map((file) => file.storageKey).sort()).toEqual(
        [serverUnit.id, serverRecord.id]
          .map((id) => `server/interpreted/${id.replace(":", "-")}.json`)
          .sort(),
      );
      expect(
        serverData.every((file) =>
          file.servedPath.startsWith("/__karst/internal/server/interpreted/"),
        ),
      ).toBe(true);
      expect(projectServerDataBytes(publication, serverUnit.id)).toEqual(serverUnit.bytes);
      expect(projectClientDataBytes(publication, serverUnit.id)).toBeUndefined();
      // The serving contract names interpreted data by unit/record id; a restore reads it from
      // the accepted-history artifacts under those ids.
      const browser = await projectBrowserShellRuntimeArtifact(publication);
      const contract = {
        browserShellRuntimeId: browser.contentId,
        clientArtifactId: value.cold.hash,
        projectId,
        publication,
        serverArtifactId: base.serverArtifact.id,
        styleArtifactId: value.styleArtifact.artifactId,
      };
      const interpretedIds = [unit.id, record.id, serverUnit.id, serverRecord.id];
      const serving = await projectServingContractArtifact(
        contract,
        new Set([value.cold.hash, base.serverArtifact.id, ...interpretedIds]),
      );
      const contractFiles = servingContractDescriptors(serving);
      expect(
        contractFiles
          .filter((file) => file.role === "client-data" || file.role === "server-data")
          .every((file) => !Object.hasOwn(file, "content")),
      ).toBe(true);
      const intent = projectDeliveryIntentV4({
        serverPieceIds: [
          ...acceptedServerArtifactPieceIdsOfArtifact(
            decodeAcceptedServerArtifact(input.serverArtifact.bytes),
          ),
        ],
        revision: 4,
        head,
        sourceManifestId,
        projectAssetManifestId,
        content: { kind: "install-required", expectedWorkspaceRevision: null },
        normalizedProjectRevisionId: projectId,
        sourceTarget: input.sourceTarget,
        clientArtifactId: value.cold.hash,
        serverArtifactId: base.serverArtifact.id,
        style: {
          acceptedStyleStateId: `ass1_b3:${"7".repeat(32)}`,
          styleArtifactId: value.styleArtifact.artifactId,
        },
        browserShellRuntimeId: browser.contentId,
        servingContractId: serving.contentId,
        interpreted: {
          clientRecordId: record.id as `b3:${string}`,
          serverRecordId: serverRecord.id as `b3:${string}`,
          unitIds: [unit.id, serverUnit.id].sort() as `b3:${string}`[],
          partIds: [],
        },
      });
      // As history's loaded sidecars do, each read of `bytes` returns a copy.
      const copying = (sidecar: { kind: string; id: string; bytes: Uint8Array }) => ({
        kind: sidecar.kind,
        id: sidecar.id,
        get bytes() {
          return sidecar.bytes.slice();
        },
      });
      const sidecars = [
        { kind: "artifact", id: serving.contentId, bytes: serving.publication.bytes },
        ...serving.pieces.map((piece) => ({ kind: "artifact", ...piece })),
        { kind: "artifact", id: value.cold.hash, bytes: value.cold.bytes },
        { kind: "artifact", id: base.serverArtifact.id, bytes: base.serverArtifact.bytes },
        ...[unit, record, serverUnit, serverRecord].map((entry) => ({
          kind: "artifact",
          ...entry,
        })),
      ].map(copying);
      const loaded = {
        kind: "loaded",
        value: { acceptedRevisionId, deliveryIntentId: intent.intentId },
        material: {
          deliveryIntent: intent,
          sidecars,
          assets: { revision: 1, assets: input.facts.assets.saved },
          assetRefs: input.facts.assets.saved,
        },
      } as never;
      vi.resetModules();
      const restart = await import("../src/publication-store.js");
      const restartReader = await import("../src/publication-reader.js");
      // History hashed each interpreted sidecar under the scheme the intent names: neither the
      // read nor serving the data hashes a unit or record id again.
      const counts = new Map<string, number>();
      const global = globalThis as { __karstWorkSinkV1?: unknown };
      const previousSink = global.__karstWorkSinkV1;
      global.__karstWorkSinkV1 = {
        count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
        span: () => undefined,
        mark: () => undefined,
      };
      let restored: Awaited<ReturnType<typeof retainedProjectPublicationFromAcceptedRevision>>;
      try {
        restored = await restart.retainedProjectPublicationFromAcceptedRevision({
          loaded,
          intent,
        });
        expect(restartReader.projectClientNfData(restored, unit.id, "unit")).toMatchObject({
          kind: "unit",
        });
        expect(restartReader.projectClientNfData(restored, record.id, "record")).toMatchObject({
          kind: "record",
        });
      } finally {
        global.__karstWorkSinkV1 = previousSink;
      }
      expect(counts.get("program.nf-record-id.bytes") ?? 0).toBe(0);
      expect(counts.get("program.nf-unit-id.bytes") ?? 0).toBe(0);
      expect(canonicalPublicationJson(restored)).toBe(canonicalPublicationJson(publication));
      expect(projectServerDataBytes(restored, serverUnit.id)).toEqual(serverUnit.bytes);
      // The first save after the restart takes each carried data file by its id instead of
      // decoding, encoding and hashing it again, and publishes what a process that never
      // restarted publishes.
      const restartHost = await import("@karst/app-host/publication");
      counts.clear();
      global.__karstWorkSinkV1 = {
        count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
        span: () => undefined,
        mark: () => undefined,
      };
      let saved: Awaited<ReturnType<typeof prepareFinalBoundProjectPublicationV2>>;
      try {
        saved = await restart.prepareFinalBoundProjectPublicationV2({
          ...input,
          serverArtifact: {
            id: input.serverArtifact.id,
            bytes: restartHost.encodeAcceptedServerArtifact(
              decodeAcceptedServerArtifact(input.serverArtifact.bytes),
            ),
          },
        });
      } finally {
        global.__karstWorkSinkV1 = previousSink;
      }
      expect(counts.get("project-service.published-data-file.reused")).toBe(4);
      expect(counts.get("project-service.published-file-hash.bytes") ?? 0).toBe(0);
      expect(canonicalPublicationJson(saved)).toBe(canonicalPublicationJson(publication));
      for (const id of [serverUnit.id, serverRecord.id])
        expect(restartReader.projectServerDataBytes(saved, id)).toEqual(
          projectServerDataBytes(publication, id),
        );
      for (const id of [unit.id, record.id])
        expect(restart.projectClientDataBytes(saved, id)).toEqual(
          projectClientDataBytes(publication, id),
        );
      vi.resetModules();
      const missing = await import("../src/publication-store.js");
      await expect(
        missing.retainedProjectPublicationFromAcceptedRevision({
          loaded: {
            kind: "loaded",
            value: { acceptedRevisionId, deliveryIntentId: intent.intentId },
            material: {
              deliveryIntent: intent,
              sidecars: sidecars.filter((sidecar) => sidecar.id !== serverUnit.id),
              assets: { revision: 1, assets: input.facts.assets.saved },
              assetRefs: input.facts.assets.saved,
            },
          } as never,
          intent,
        }),
      ).rejects.toThrow(/is missing/);
    });
  });

  it("refuses a delta reference whose retained bytes have a different hash", async () => {
    const input = publicationInput();
    const delta = moduleOf("export default () => 'real delta';\n");
    const forgedHash = `b3:${"f".repeat(64)}` as const;
    await expect(
      prepareFinalBoundProjectPublicationV2({
        ...input,
        client: {
          ...input.client,
          deltas: new Map([
            [
              "src/app.tsx#default",
              {
                ...delta,
                hash: forgedHash,
                url: clientModuleUrl(forgedHash),
              },
            ],
          ]),
        },
      }),
    ).rejects.toThrow(/retained client module bytes differ/);
  });

  it("refuses a browser application carrier that differs from the exact accepted target", async () => {
    const input = publicationInput();
    await expect(
      prepareFinalBoundProjectPublicationV2({
        ...input,
        occurrence: {
          ...input.occurrence,
          acceptedTransitionId: `apt3_b3:${"f".repeat(32)}`,
        },
      }),
    ).rejects.toThrow(/accepted occurrence/);
    await expect(
      prepareFinalBoundProjectPublicationV2({
        ...input,
        occurrence: { ...input.occurrence, rosterId: `b3:${"e".repeat(32)}` },
      }),
    ).rejects.toThrow(/accepted occurrence/);
    await expect(
      prepareFinalBoundProjectPublicationV2({
        ...input,
        applicationPlan: currentClientApplicationPlanV1({
          ...input.applicationPlan,
          imageId: asReleaseImageId(`b3:${"d".repeat(32)}`),
        }),
      }),
    ).rejects.toThrow(/accepted occurrence/);
  });

  it("refuses a client claim carrying the wrong accepted target or application plan", async () => {
    const input = publicationInput();
    const preaccept = clientRevisionClaimManifestV1({
      artifactAuthorityId: input.client.cold!.hash as `b3:${string}`,
      entry: input.client.entry,
      entryPath: input.client.entryPath,
      metadataRoot: null,
    });
    const otherTarget = certifiedSourceTargetV1({
      revision: 1,
      head,
      acceptedRevisionId: `apr2_b3:${"d".repeat(32)}`,
      acceptedTransitionId: `apt3_b3:${"e".repeat(32)}`,
      rosterId: `b3:${"f".repeat(32)}`,
    });
    const otherPlan = currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget: otherTarget,
      imageId: asReleaseImageId(input.client.cold!.hash),
      predecessorImageId: null,
      bindings: [],
      renames: [],
      disposals: [],
    });
    await expect(
      prepareFinalBoundProjectPublicationV2({
        ...input,
        client: {
          ...input.client,
          claimManifest: clientRevisionClaimManifestV2({
            preaccept,
            sourceTarget: otherTarget,
            applicationPlan: otherPlan,
          }),
        },
      }),
    ).rejects.toThrow(/accepted occurrence/);

    const wrongImagePlan = currentClientApplicationPlanV1({
      ...input.applicationPlan,
      imageId: asReleaseImageId(`b3:${"d".repeat(32)}`),
    });
    await expect(
      prepareFinalBoundProjectPublicationV2({
        ...input,
        client: {
          ...input.client,
          claimManifest: clientRevisionClaimManifestV2({
            preaccept,
            sourceTarget: input.sourceTarget,
            applicationPlan: wrongImagePlan,
          }),
        },
      }),
    ).rejects.toThrow(/accepted occurrence/);
  });

  it("validates paths before trusting locally constructed publication files", async () => {
    const input = publicationInput();
    const asset = input.facts.assets.saved[0]!;
    await expect(
      prepareFinalBoundProjectPublicationV2({
        ...input,
        facts: {
          ...input.facts,
          assets: {
            ...input.facts.assets,
            saved: [{ ...asset, path: "public/../escape.png" }, ...input.facts.assets.saved],
          },
        },
      }),
    ).rejects.toThrow(/storageKey escapes/);
  });

  it("snapshots foreign module bytes before asynchronous publication work", async () => {
    const value = fixture();
    const original = Uint8Array.from(value.cold.bytes);
    const digest = vi.spyOn(hashing, "hashCanonicalId").mockImplementation((prefix, bytes) => {
      const id = hashCanonicalIdOriginal(prefix, bytes);
      if (id === value.cold.hash) queueMicrotask(() => value.cold.bytes.fill(32));
      return id;
    });
    try {
      const publication = await prepareFinalBoundProjectPublicationV2(publicationInput(value));
      const file = publication.material.files.find((file) => file.digest === value.cold.hash)!;
      expect(encoder.encode(file.content)).toEqual(original);
    } finally {
      digest.mockRestore();
    }
  });

  it("routes the stylesheet by its CSS bytes alone", async () => {
    const stylesheetOf = async (style: Parameters<typeof fixture>[1]) => {
      const value = fixture("", style);
      const publication = await prepareFinalBoundProjectPublicationV2(publicationInput(value));
      return {
        path: publication.material.files.find(
          (file) =>
            file.storageKey ===
            `assets/style.${value.styleArtifact.artifactId.slice("b3:".length)}.css`,
        )!.servedPath,
        assetPath: publication.material.files.find((file) =>
          file.servedPath.startsWith("/__karst/style/"),
        )!.servedPath,
      };
    };
    const before = await stylesheetOf({});
    // A new Tailwind candidate moves the compile input; identical CSS keeps the stylesheet route.
    const newCandidate = await stylesheetOf({ compileInputId: `sci2_b3:${"c".repeat(32)}` });
    expect(newCandidate.path).toBe(before.path);
    expect(newCandidate.assetPath).not.toBe(before.assetPath);
    const changedCss = await stylesheetOf({ css: ".hero{color:teal}\n" });
    expect(changedCss.path).not.toBe(before.path);
    expect(changedCss.assetPath).toBe(before.assetPath);
  });

  it("owns exact final owner bytes and reconstructs the serving publication without preparation", async () => {
    const value = fixture();
    const input = publicationInput(value);
    const publication = await prepareFinalBoundProjectPublicationV2(input);

    expect((publication.checkpoint as { revision: number }).revision).toBe(6);
    expect(publication.receipt).toMatchObject({
      acceptedRevisionId,
      acceptedHead: head,
      projectId,
      stylesheetGraph: {
        selectedEntries: ["src/App.css"],
        compileInputId: defaultCompileInputId,
        artifactId: value.styleArtifact.artifactId,
      },
    });
    const stylesheet = publication.material.files.find(
      (file) =>
        file.storageKey ===
        `assets/style.${value.styleArtifact.artifactId.slice("b3:".length)}.css`,
    );
    expect(stylesheet).toMatchObject({
      role: "browser-asset",
      servedPath: `/__karst/stylesheet/${publication.receipt.stylesheetGraph.cssDigest.slice("b3:".length)}`,
    });
    expect(
      publication.material.files.find(
        (file) =>
          file.servedPath.startsWith(`/__karst/style/${defaultCompileInputId}/`) &&
          file !== stylesheet,
      )?.content,
    ).toBe(Buffer.from(input.facts.assets.saved[0]!.bytes).toString("base64"));

    const deliveryHash = vi.spyOn(hashing, "hashCanonicalId");
    let browser: Awaited<ReturnType<typeof projectBrowserShellRuntimeArtifact>>;
    try {
      browser = await projectBrowserShellRuntimeArtifact(publication);
      expect(deliveryHash).toHaveBeenCalledTimes(1);
      expect(deliveryHash.mock.calls[0]?.[1]).toEqual(browser.publication.bytes);
    } finally {
      deliveryHash.mockRestore();
    }
    const contract = {
      browserShellRuntimeId: browser.contentId,
      clientArtifactId: value.cold.hash,
      projectId,
      publication,
      serverArtifactId: value.serverArtifact.id,
      styleArtifactId: value.styleArtifact.artifactId,
    };
    const carried = new Set<string>([value.cold.hash, value.serverArtifact.id]);
    const serving = await projectServingContractArtifact(contract, carried);
    const contractFiles = servingContractDescriptors(serving);
    expect(contractFiles.every((file) => !Object.hasOwn(file, "content"))).toBe(true);
    // A project asset's file (its compiled style route here) is no piece: history holds its
    // bytes once, in the asset's own object.
    const assetFiles = contractFiles.filter((file) => file.storageKey.startsWith("__karst/style/"));
    expect(assetFiles).toHaveLength(input.facts.assets.saved.length);
    expect(new Set(serving.pieces.map((piece) => piece.id))).toEqual(
      new Set([
        ...contractFiles
          .filter((file) => !assetFiles.includes(file))
          .map((file) => file.digest)
          .filter((id) => !carried.has(id)),
        ...servingContractBlocks(serving).map((block) => block.id),
      ]),
    );
    const intent = projectDeliveryIntentV4({
      serverPieceIds: [
        ...acceptedServerArtifactPieceIdsOfArtifact(
          decodeAcceptedServerArtifact(input.serverArtifact.bytes),
        ),
      ],
      revision: 4,
      head,
      sourceManifestId,
      projectAssetManifestId,
      content: { kind: "install-required", expectedWorkspaceRevision: null },
      normalizedProjectRevisionId: projectId,
      sourceTarget: input.sourceTarget,
      clientArtifactId: value.cold.hash,
      serverArtifactId: value.serverArtifact.id,
      style: {
        acceptedStyleStateId: `ass1_b3:${"7".repeat(32)}`,
        styleArtifactId: value.styleArtifact.artifactId,
      },
      browserShellRuntimeId: browser.contentId,
      servingContractId: serving.contentId,
    });
    const loaded = {
      kind: "loaded",
      value: { acceptedRevisionId, deliveryIntentId: intent.intentId },
      material: {
        deliveryIntent: intent,
        sidecars: [
          { kind: "artifact", id: serving.contentId, bytes: serving.publication.bytes },
          ...serving.pieces.map((piece) => ({ kind: "artifact", ...piece })),
        ],
        assets: { revision: 1, assets: input.facts.assets.saved },
        assetRefs: input.facts.assets.saved,
      },
    } as unknown as Parameters<typeof retainedProjectPublicationFromAcceptedRevision>[0]["loaded"];
    const retained = await retainedProjectPublicationFromAcceptedRevision({
      loaded,
      intent,
    });
    expect(retained).toBe(publication);
    expect(canonicalPublicationJson(retained)).toBe(canonicalPublicationJson(publication));
    const retainedStylesheet = await retainedAcceptedStylesheetV2({
      accepted: loaded.value,
      material: loaded.material,
    } as never);
    expect(retainedStylesheet).toEqual({
      contentId: publication.receipt.stylesheetGraph.cssDigest,
      bytes: value.styleArtifact.css.bytes,
    });

    for (const substituted of [
      { ...intent, sourceManifestId: `sm1_b3:${"a".repeat(32)}` as const },
      { ...intent, projectAssetManifestId: `pam1_b3:${"a".repeat(32)}` as const },
    ]) {
      await expect(
        retainedProjectPublicationFromAcceptedRevision({
          loaded,
          intent: substituted,
        }),
      ).rejects.toThrow(/different accepted source or asset manifests/);
    }

    vi.resetModules();
    const restart = await import("../src/publication-store.js");
    const restartReader = await import("../src/publication-reader.js");
    const carriedSidecars = [
      { kind: "artifact", id: value.cold.hash, bytes: value.cold.bytes },
      { kind: "artifact", id: value.serverArtifact.id, bytes: value.serverArtifact.bytes },
    ];
    // History hashed every sidecar when it loaded them: the read hashes no file content and no
    // server artifact piece (accepted-project-history.contract.test.ts refuses damaged ones).
    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    const previousSink = global.__karstWorkSinkV1;
    global.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    let reloaded: Awaited<ReturnType<typeof retainedProjectPublicationFromAcceptedRevision>>;
    // The module instance the freshly imported store hashes with.
    const restartHashing = await import("@karst/crypto");
    const carriedHashes = vi.spyOn(restartHashing, "hashCanonicalId");
    try {
      reloaded = await restart.retainedProjectPublicationFromAcceptedRevision({
        loaded: {
          ...loaded,
          material: {
            ...loaded.material,
            sidecars: [...loaded.material.sidecars, ...carriedSidecars],
          },
        } as never,
        intent,
      });
    } finally {
      global.__karstWorkSinkV1 = previousSink;
    }
    // Nor any digest, asset id or delivery artifact id its writer derived from those bytes, and
    // neither the style nor the server artifact is decoded. What remains: the checkpoint expansion
    // builds the client claim manifest from its parts (its pre-accept and full ids).
    const carriedHashCalls = carriedHashes.mock.calls.length;
    carriedHashes.mockRestore();
    expect(counts.get("server-host.artifact-piece-verify.bytes") ?? 0).toBe(0);
    expect(carriedHashCalls).toBe(2);
    expect(reloaded).not.toBe(publication);
    expect(canonicalPublicationJson(reloaded)).toBe(canonicalPublicationJson(publication));
    // A restart settles its delivery twice; the repeat read of the same contract bytes reuses the
    // publication the first read verified.
    const rehash = vi.spyOn(restartHashing, "hashCanonicalId");
    try {
      await expect(
        restart.retainedProjectPublicationFromAcceptedRevision({ loaded, intent }),
      ).resolves.toBe(reloaded);
      expect(rehash).not.toHaveBeenCalled();
    } finally {
      rehash.mockRestore();
    }
    // The first save after the restart: each text file the read carried is taken with its
    // verified bytes, so no file is decoded, encoded or hashed again, and the publication and
    // its pieces equal those of a process that never restarted.
    counts.clear();
    global.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    // The restarted process produces its own server artifact.
    const restartHost = await import("@karst/app-host/publication");
    const serverBytes = restartHost.encodeAcceptedServerArtifact(
      decodeAcceptedServerArtifact(input.serverArtifact.bytes),
    );
    let saved: Awaited<ReturnType<typeof prepareFinalBoundProjectPublicationV2>>;
    let savedServing: Awaited<ReturnType<typeof projectServingContractArtifact>>;
    try {
      saved = await restart.prepareFinalBoundProjectPublicationV2({
        ...input,
        serverArtifact: { id: input.serverArtifact.id, bytes: serverBytes },
      });
      savedServing = await restart.projectServingContractArtifact(
        { ...contract, publication: saved },
        carried,
      );
    } finally {
      global.__karstWorkSinkV1 = previousSink;
    }
    expect(counts.get("project-service.published-file-hash.bytes") ?? 0).toBe(0);
    expect(counts.get("project-service.published-file-hash.reused-bytes")).toBeGreaterThan(0);
    expect(canonicalPublicationJson(saved)).toBe(canonicalPublicationJson(publication));
    expect(savedServing.contentId).toBe(serving.contentId);
    expect(savedServing.pieces).toEqual(serving.pieces);
    // The checkpoint parts the read expanded are the save's: it encodes only the pieces of files
    // it built, never a checkpoint part. Of those (an image, the server artifact's piece), the
    // image is a project asset's file, which history holds in the asset's object, not a piece.
    const built = saved.material.files.filter(
      (file) => !reloaded.material.files.includes(file) && !carried.has(file.digest),
    );
    expect(built.map((file) => file.role).sort()).toEqual(["browser-asset", "server-piece"]);
    expect(counts.get("project-service.publication-piece.encode.bytes")).toBe(
      built
        .filter((file) => file.role === "server-piece")
        .reduce((sum, file) => sum + restartReader.projectPublishedFileBytes(file).byteLength, 0),
    );

    // Warm = cold: a changed first save over the publication owned from history has the parts,
    // ids, bytes and pieces of the same save in a process that never restarted, and encodes
    // only the files that save encodes.
    const changedValue = fixture("export const changed = true;\n");
    const changed = publicationInput(changedValue);
    const changedContract = { ...contract, clientArtifactId: changedValue.cold.hash };
    const changedCarried = new Set([changedValue.cold.hash, changed.serverArtifact.id]);
    const encodedBy = async <T>(build: () => Promise<T>) => {
      counts.clear();
      global.__karstWorkSinkV1 = {
        count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
        span: () => undefined,
        mark: () => undefined,
      };
      try {
        const value = await build();
        return { value, encoded: counts.get("project-service.publication-piece.encode.bytes") };
      } finally {
        global.__karstWorkSinkV1 = previousSink;
      }
    };
    const cold = await encodedBy(async () => {
      const next = await prepareFinalBoundProjectPublicationV2(changed);
      const contract = { ...changedContract, publication: next };
      return { next, serving: await projectServingContractArtifact(contract, changedCarried) };
    });
    vi.resetModules();
    const second = await import("../src/publication-store.js");
    const secondHost = await import("@karst/app-host/publication");
    const owned = await second.retainedProjectPublicationFromAcceptedRevision({
      loaded: {
        ...loaded,
        material: {
          ...loaded.material,
          sidecars: [...loaded.material.sidecars, ...carriedSidecars],
        },
      } as never,
      intent,
    });
    const warm = await encodedBy(async () => {
      const next = await second.prepareFinalBoundProjectPublicationV2({
        ...changed,
        serverArtifact: {
          id: changed.serverArtifact.id,
          bytes: secondHost.encodeAcceptedServerArtifact(
            decodeAcceptedServerArtifact(changed.serverArtifact.bytes),
          ),
        },
      });
      const contract = { ...changedContract, publication: next };
      return {
        next,
        serving: await second.projectServingContractArtifact(contract, changedCarried),
      };
    });
    expect(canonicalPublicationJson(warm.value.next)).toBe(
      canonicalPublicationJson(cold.value.next),
    );
    expect(warm.value.serving.contentId).toBe(cold.value.serving.contentId);
    expect(warm.value.serving.pieces).toEqual(cold.value.serving.pieces);
    expect(warm.encoded).toBe(cold.encoded);
    const parts = (value: typeof owned) =>
      value.material.files.filter((file) => file.role === "checkpoint-part");
    const kept = parts(warm.value.next).filter((file) => parts(owned).includes(file));
    expect(kept.length).toBeGreaterThan(1);
    expect(kept.length).toBeLessThan(parts(warm.value.next).length);
    vi.resetModules();
    const missing = await import("../src/publication-store.js");
    await expect(
      missing.retainedProjectPublicationFromAcceptedRevision({
        loaded: {
          ...loaded,
          material: {
            ...loaded.material,
            sidecars: [...loaded.material.sidecars, carriedSidecars[0]],
          },
        } as never,
        intent,
      }),
    ).rejects.toThrow(/is missing/);
  });

  it("keeps no correspondence: a client-root successor has no UI handoff and its checkpoint omits it", async () => {
    const successor = successorTarget();
    const previous = await prepareFinalBoundProjectPublicationV2(publicationInput());
    const publication = await prepareFinalBoundProjectPublicationV2({
      ...publicationInput(fixture(), successor),
      previous,
    });
    expect(projectPublicationUiHandoff(publication)).toBeUndefined();
    expect(publication.checkpoint).not.toHaveProperty("correspondence");
  });

  it("pairs a server-owned successor's server sites against the release served at build", async () => {
    const successor = successorTarget();
    const previous = await prepareFinalBoundProjectPublicationV2(projectedPublicationInput());
    const input = projectedPublicationInput(false, "/", successor);
    const publication = await prepareFinalBoundProjectPublicationV2({ ...input, previous });
    expect(projectPublicationUiHandoff(publication)).toEqual({
      previous: previous.material.publicationDigest,
      previousRosterId: successor.correspondence.previousRosterId,
      nextRosterId: successor.rosterId,
      correspondingServerSites: [],
    });
    // Warm = cold: the pairs equal those computed from both plans and the correspondence.
    expect(projectPublicationUiHandoff(publication)).toEqual(
      publicationUiHandoffV1(
        {
          publicationDigest: previous.material.publicationDigest,
          acceptedHead: previous.receipt.acceptedHead,
          plan: serverOwnedUiPlan(previous),
        },
        serverOwnedUiPlan(publication),
        successor.correspondence,
        successor.correspondence.authoredSites,
      ),
    );
    // Without the served release, or against a release at another head, there is no handoff.
    expect(
      projectPublicationUiHandoff(await prepareFinalBoundProjectPublicationV2(input)),
    ).toBeUndefined();
    const elsewhere = await prepareFinalBoundProjectPublicationV2({
      ...input,
      previous: publication,
    });
    expect(projectPublicationUiHandoff(elsewhere)).toBeUndefined();
  });

  it("restores a successor publication without decoding or reading its correspondence", async () => {
    const successor = successorTarget();
    const value = fixture();
    const input = publicationInput(value, successor);
    const publication = await prepareFinalBoundProjectPublicationV2(input);
    const browser = await projectBrowserShellRuntimeArtifact(publication);
    const serving = await projectServingContractArtifact(
      {
        browserShellRuntimeId: browser.contentId,
        clientArtifactId: value.cold.hash,
        projectId,
        publication,
        serverArtifactId: value.serverArtifact.id,
        styleArtifactId: value.styleArtifact.artifactId,
      },
      new Set(),
    );
    const intent = projectDeliveryIntentV4({
      serverPieceIds: [
        ...acceptedServerArtifactPieceIdsOfArtifact(
          decodeAcceptedServerArtifact(input.serverArtifact.bytes),
        ),
      ],
      revision: 4,
      head: successor.head,
      sourceManifestId,
      projectAssetManifestId,
      content: { kind: "install-required", expectedWorkspaceRevision: null },
      normalizedProjectRevisionId: projectId,
      sourceTarget: input.sourceTarget,
      clientArtifactId: value.cold.hash,
      serverArtifactId: value.serverArtifact.id,
      style: {
        acceptedStyleStateId: `ass1_b3:${"7".repeat(32)}`,
        styleArtifactId: value.styleArtifact.artifactId,
      },
      browserShellRuntimeId: browser.contentId,
      servingContractId: serving.contentId,
    });
    const parts = successor.correspondence.parts.map((part) => ({
      bytes: atlas.encodeProjectCorrespondencePartV1(part),
    }));
    const { nodes } = atlas.partTreeObjectsV1(
      atlas.projectCorrespondenceTreeV1(successor.correspondence),
    );
    const nodeBytes = new Map<string, Uint8Array>(
      nodes.map((node) => [node.id, atlas.partTreeNodeBytesV1(node)]),
    );
    // As history does at load: the index, its part tree and each part decoded once (by the atlas
    // instance the store uses).
    const load = (
      bytes: Uint8Array,
      retainedParts = parts,
      servingBytes = serving.publication.bytes,
      restartAtlas: typeof atlas = atlas,
    ) =>
      ({
        value: { acceptedRevisionId, deliveryIntentId: intent.intentId },
        material: {
          deliveryIntent: intent,
          assets: { revision: 1, assets: input.facts.assets.saved },
          assetRefs: input.facts.assets.saved,
          sidecars: [
            { kind: "artifact", id: serving.contentId, bytes: servingBytes },
            ...serving.pieces.map((piece) => ({ kind: "artifact", ...piece })),
          ],
          correspondence: {
            index: restartAtlas.decodeAcceptedProjectCorrespondence(bytes, (id) =>
              nodeBytes.get(id),
            ),
            parts: retainedParts.map((part) =>
              restartAtlas.decodeProjectCorrespondencePartV1(part.bytes),
            ),
          },
        },
      }) as unknown as Parameters<
        typeof retainedProjectPublicationFromAcceptedRevision
      >[0]["loaded"];
    const bytes = atlas.encodeAcceptedProjectCorrespondence(successor.correspondence);
    // A successor's read decodes (and so hashes) neither the correspondence index nor any part:
    // history decoded each once at load and handed the values over.
    vi.resetModules();
    const counted = await import("../src/publication-store.js");
    const countedReader = await import("../src/publication-reader.js");
    const loaded = load(bytes, parts, serving.publication.bytes, await import("@karst/atlas"));
    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    const previousSink = global.__karstWorkSinkV1;
    global.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    let restored: Awaited<ReturnType<typeof retainedProjectPublicationFromAcceptedRevision>>;
    try {
      restored = await counted.retainedProjectPublicationFromAcceptedRevision({ loaded, intent });
    } finally {
      global.__karstWorkSinkV1 = previousSink;
    }
    expect(counts.get("program.correspondence-index-decode.bytes") ?? 0).toBe(0);
    expect(counts.get("program.correspondence-part-decode.bytes") ?? 0).toBe(0);
    // Nor is the server artifact decoded.
    expect(counts.get("server-host.artifact-blob-hash.bytes") ?? 0).toBe(0);
    expect(canonicalPublicationJson(restored)).toBe(canonicalPublicationJson(publication));
    // A restored publication has no UI handoff: only a build pairs server sites.
    expect(countedReader.projectPublicationUiHandoff(restored)).toBeUndefined();

    vi.resetModules();
    const store = await import("../src/publication-store.js");
    await expect(
      store.retainedProjectPublicationFromAcceptedRevision({
        loaded: load(
          bytes,
          parts,
          encoder.encode(`${new TextDecoder().decode(serving.publication.bytes)} `),
        ),
        intent,
      }),
    ).rejects.toThrow(/retained serving contract is not canonical/);
    await expect(
      store.retainedProjectPublicationFromAcceptedRevision({ loaded: load(bytes), intent }),
    ).resolves.toBeDefined();
  });

  it("refuses an altered correspondence index before publication", async () => {
    const successor = successorTarget();
    const forged = { ...successor.correspondence, previousRosterId: `b3:${"f".repeat(32)}` };
    await expect(
      prepareFinalBoundProjectPublicationV2({
        ...publicationInput(fixture(), successor),
        correspondence: forged as DirectProjectCorrespondenceV3,
      }),
    ).rejects.toThrow(/index digest mismatch/);
  });
});

describe("a publication crossing to serving", () => {
  const edits = () => [
    publicationInput(),
    publicationInput(fixture("export const changed = 1;\n", { css: ".hero{color:red}\n" })),
    publicationInput(fixture(), successorTarget()),
    projectedPublicationInput(true),
    projectedPublicationInput(false, "/next"),
  ];
  /** What serving reads of a publication, as comparable data. */
  const served = (
    publication: Awaited<ReturnType<typeof prepareFinalBoundProjectPublicationV2>>,
  ) => ({
    receipt: publication.receipt,
    checkpoint: publication.checkpoint,
    material: publication.material,
    environmentNames: projectPublicationEnvironmentNames(publication),
    uiHandoff: projectPublicationUiHandoff(publication),
  });
  const cross = (posted: PostedPublicationV1) => structuredClone(posted);

  it("serves each publication of an edit sequence as built, from deltas against the last list", async () => {
    const sender = createPublicationSenderV1();
    const receiver = createPublicationReceiverV1();
    let previous: Awaited<ReturnType<typeof prepareFinalBoundProjectPublicationV2>> | undefined;
    for (const input of edits()) {
      const built = await prepareFinalBoundProjectPublicationV2(input);
      const posted = sender.post(built);
      const received = receiver.receive(cross(posted));
      expect(served(received)).toEqual(served(built));
      // Warm = cold: a fresh serving side given the whole publication holds the same one.
      const whole = createPublicationSenderV1().post(built);
      expect(whole.material.put).toHaveLength(built.material.files.length);
      expect(served(createPublicationReceiverV1().receive(cross(whole)))).toEqual(served(built));
      if (previous !== undefined) {
        // Only added or changed rows cross, and none whose text the last list holds.
        const kept = built.material.files.filter((file) =>
          previous!.material.files.some(
            (prior) => prior.storageKey === file.storageKey && prior.digest === file.digest,
          ),
        );
        expect(kept.length).toBeGreaterThan(0);
        expect(posted.material.put.length).toBe(built.material.files.length - kept.length);
        const heldDigests = new Set(previous.material.files.map((file) => file.digest));
        for (const row of posted.material.put)
          expect(row.content === undefined).toBe(heldDigests.has(row.digest));
      }
      previous = built;
    }
  });

  it("refuses a merged list that is not the built one, and recovers by a whole post", async () => {
    const [first, second] = await Promise.all(
      edits()
        .slice(0, 2)
        .map((input) => prepareFinalBoundProjectPublicationV2(input)),
    );
    const sender = createPublicationSenderV1();
    const receiver = createPublicationReceiverV1();
    receiver.receive(cross(sender.post(first!)));
    const posted = cross(sender.post(second!));
    const tampered = (change: (material: PostedPublicationV1["material"]) => object) =>
      ({ ...posted, material: { ...posted.material, ...change(posted.material) } }) as never;
    const refused = {
      code: "KST_PUBLICATION_HELD",
      repair: { params: { reason: "crossing-mismatch" } },
    };
    /** What `receive` throws: the refusal is synchronous, so serving applies it in order. */
    const refusal = (receive: () => unknown): unknown => {
      try {
        receive();
      } catch (error) {
        return error;
      }
      throw new Error("the posted publication was not refused");
    };
    // A dropped row, a row from another publication, and a forged digest: each is refused.
    expect(
      refusal(() =>
        createPublicationReceiverV1().receive(
          tampered(() => ({ removed: [], put: [], total: first!.material.files.length })),
        ),
      ),
    ).toMatchObject(refused);
    const fresh = createPublicationReceiverV1();
    fresh.receive(cross(createPublicationSenderV1().post(first!)));
    expect(
      refusal(() => fresh.receive(tampered((material) => ({ put: material.put.slice(1) })))),
    ).toMatchObject(refused);
    // A refusal clears what serving holds: the next delta is refused too, until a whole post.
    expect(refusal(() => fresh.receive(posted))).toMatchObject(refused);
    const resent = createPublicationSenderV1().post(second!);
    expect(served(fresh.receive(cross(resent)))).toEqual(served(second!));
    expect(
      refusal(() =>
        receiver.receive(tampered(() => ({ publicationDigest: `b3:${"0".repeat(32)}` }))),
      ),
    ).toMatchObject(refused);
  });

  it("serves a staged publication by its name, as a post would; a name it does not hold is refused", async () => {
    const built = await Promise.all(
      edits().map((input) => prepareFinalBoundProjectPublicationV2(input)),
    );
    const sender = createPublicationSenderV1();
    const receiver = createPublicationReceiverV1();
    const ref = (publication: (typeof built)[number]) => ({
      staged: {
        publicationRef: publication.receipt.publicationRef,
        publicationDigest: publication.material.publicationDigest,
      },
    });
    for (const [index, publication] of built.entries()) {
      receiver.stage(cross(sender.post(publication)));
      // Staging serves nothing: the receiver holds it only for the promotion that names it.
      expect(served(receiver.staged()!)).toEqual(served(publication));
      const received = receiver.receive(ref(publication));
      // Warm = cold: the staged publication is the one a fresh whole post gives.
      expect(served(received)).toEqual(served(publication));
      expect(served(received)).toEqual(
        served(
          createPublicationReceiverV1().receive(
            cross(createPublicationSenderV1().post(publication)),
          ),
        ),
      );
      expect(receiver.staged()).toBeUndefined();
      // A stage the promotion does not follow (a failed activation): the next stage is a delta
      // against it, and still merges to the built list.
      if (index === 1) receiver.stage(cross(sender.post(built[2]!)));
    }
    const refused = {
      code: "KST_PUBLICATION_HELD",
      repair: { params: { reason: "crossing-mismatch" } },
    };
    const refusal = (receive: () => unknown): unknown => {
      try {
        receive();
      } catch (error) {
        return error;
      }
      throw new Error("the staged publication was not refused");
    };
    // Nothing staged, or another publication staged: refused, and the receiver is reset.
    expect(refusal(() => createPublicationReceiverV1().receive(ref(built[0]!)))).toMatchObject(
      refused,
    );
    const other = createPublicationReceiverV1();
    other.stage(cross(createPublicationSenderV1().post(built[0]!)));
    expect(refusal(() => other.receive(ref(built[1]!)))).toMatchObject(refused);
    expect(other.staged()).toBeUndefined();
  });
});
