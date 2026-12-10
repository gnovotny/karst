/**
 * Browser hydration and lifecycle through the real project document path in Chrome.
 *
 * Real: the project browser shell bundle built from source (`project-browser-entry.ts`), the
 * project gateway (`createProjectBrowserGateway`: selection, attempt lifetimes, reload targets,
 * exact asset resolution, SSR document assembly), the compiled browser images (`emitRevision` and
 * the production link's deltas) and the SSR HTML from the production render adapter
 * (`installUiRenderModuleV1`) over each image's sealed UI plan.
 *
 * TEST-LOCAL: the host half. `application.bootstrap` renders in-process instead of in the host
 * child's module worker and streams its answer as the host's NDJSON frames (S3B: shell, each later
 * Solid write, one terminal frame) through the production frame reader; it answers render reads
 * from a fixed query envelope, and `forward` stands in
 * for the host's query/function routes. Publications and promotion records are fabricated from the
 * compiled outputs. The host's pending-binding retention and the product activation path are
 * not exercised here; the product qualification closes the product trace.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeProjectModules } from "@karst/nf-transform";
import { hashCanonicalId } from "@karst/crypto";
import {
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientDataUrl,
  clientModuleUrl,
  currentClientApplicationPlanV1,
  libraryBindingFromBytes,
  nativeServerIdentitiesV1,
  nativeSolidDataOperationsOf,
  runtimeSignalPlanV1,
  type ReleaseImageId,
  type UiPlanV1,
} from "@karst/atlas";
import {
  ACTIVE_QUERY_KEYS_HEADER,
  createQueryResponseMetadataV3,
  decodeActiveQueryKeyRequest,
  decodeQueryCoverageRequest,
  QUERY_COVERAGE_HEADER,
  type InvocationCoverageV1,
  type QueryCoverageRequestV1,
} from "@karst/server-operation/query";
import { encodeOperationResult, encodeTransportTuple } from "@karst/server-operation";
import { buildSync } from "esbuild";
import type { Page, Request as PlaywrightRequest } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import {
  attachNativeUiServerUnitsV1,
  composeNativeUiEmissionV1,
  emitRevision,
} from "../src/session-compile";
import { linkedDeltas } from "./linked-deltas";
// karstbox's sandbox header row, whose `default-src 'none'` CSP the font test injects.
import { headerTable } from "../../browser-runtime/src/headers";
import {
  uiRenderHydrationOfPlanV1,
  type UiRenderHydrationV1,
  type UiRenderReadCallV1,
  type UiRenderReadResultV1,
} from "../src/server/ui-render";
import { acceptedSourceAuthorImportableMembership } from "../../authoring/src/accepted-source-membership";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { admittedNativeClientInput } from "../../authoring/src/client-revision-core";
import { deriveProject, normalizeOptionsForDerive } from "../../authoring/src/project-derive";
import { prepareUiPlacementV1 } from "../../authoring/src/ui-placement-projection";
import { sealEmittedUiPlanV1 } from "../../authoring/src/ui-plan-emission";
import { buildProjectBrowserBundle } from "../../browser-shell/build.mjs";
import { ProjectShellAssets } from "../../browser-shell/src/project-shell-assets";
import {
  addStreamMuxObserver,
  streamMuxOpensOf,
} from "../../browser-shell/test/helpers/stream-mux-observer";
import {
  PROJECT_EXACT_RELOAD_KEY,
  PROJECT_EXACT_RELOAD_TARGET_KEY,
} from "../../browser-shell/src/project-exact-reload";
import {
  createProjectBrowserGateway,
  startProjectBrowserService,
  type ProjectBrowserApplicationAuthority,
} from "../../project-service/src/project-browser-service";
import { createServedRelease } from "../../project-service/src/served-release";
import { createAuthoringEvents } from "../../project-service/src/authoring-events";
import type { ProjectBootstrapClock } from "../../project-service/src/project-bootstrap-lifetime";
import type { ProjectActivityEventV1 } from "../../project-service/src/activity";
import {
  projectBrowserReopenRequest,
  type ProjectPromotionRecord,
} from "../../project-service/src/project-promotion";
import type {
  BoundProjectPublication,
  ProjectPublishedFile,
} from "../../project-service/src/publication-store";
import {
  descriptorBlocksOf,
  ownPostedPublicationV1,
  publicationMaterialDigestOf,
} from "../../project-service/src/publication-reader";
import { acceptedServerArtifactFiles } from "../../project-service/test/accepted-server-artifact-files";
import { reserveLoopbackPort } from "../../project-service/src/local-process-lifecycle";
import {
  UI_BOOTSTRAP_RENDER_DEADLINE_MS,
  encodeUiBootstrapFrameV1,
  readUiBootstrapFramesV1,
  type UiBootstrapAttemptIdV1,
  type UiBootstrapFrameV1,
} from "../../app-host/src/ui-bootstrap-protocol";
import { QUERY_REFRESH_DISCONNECT_GRACE_MS } from "../../app-host/src/query-refresh-recovery";
import {
  frozenClientLibraryFixture,
  testEcosystemBundleBuilder,
} from "./frozen-client-library-fixture";
import type { EcosystemBundleBuilder } from "../src/session-compile";
import {
  compileLibraryPartition,
  libraryLinkModules,
  libraryPartitionLink,
  type LibraryPartition,
} from "../src/compile/library-partition";
import { diskFileStore } from "@karst/dependencies/files-node";
import { resolveImport } from "@karst/dependencies/resolver";
import {
  installTestBuiltCatalog,
  installTestDependencies,
  installTestReleasePackages,
  TEST_KARST_SOLID_PEER_EDGES,
} from "../../project-service/test/project-dependencies-fixture";
import { bundleUiRenderer, type CompiledUiProject } from "./ui-render-fixture";
import { newChromeContext } from "./shared-chrome";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

type UiBootstrapShellFrame = Extract<UiBootstrapFrameV1, { kind: "shell" }>;
/** A stand-in host answer override: one pre-shell terminal frame without its attempt id. */
type StandInPreShellAnswer =
  | { readonly kind: "csr"; readonly reason: "route-unmatched" }
  | Omit<Extract<UiBootstrapFrameV1, { kind: "unavailable" }>, "attemptId">
  | Omit<Extract<UiBootstrapFrameV1, { kind: "failure" }>, "attemptId">;
const PROJECT_ID = `npr2_b3:${"a".repeat(32)}` as const;
const EPOCH = "ssr-t7";
const encoder = new TextEncoder();
const ATTEMPT_HEADER = "x-karst-bootstrap-attempt";

// The installed graph the pages import from: the Router plus `karst/reactive-data` built from source.
const REPO = fileURLToPath(new URL("../../../", import.meta.url));
let installedEcosystemRoot: string | undefined;
let installedEcosystemBuilder: ReturnType<typeof testEcosystemBundleBuilder> | undefined;
function ecosystemRoot(): string {
  if (installedEcosystemRoot !== undefined) return installedEcosystemRoot;
  const root = mkdtempSync(join(tmpdir(), "karst-t7-ecosystem-"));
  for (const [scope, name] of [
    ["@solidjs", "meta"],
    ["@solidjs", "router"],
    ["@solidjs", "web"],
  ] as const) {
    mkdirSync(join(root, "node_modules", scope), { recursive: true });
    symlinkSync(
      join(REPO, "node_modules/.pnpm/node_modules", scope, name),
      join(root, "node_modules", scope, name),
      "dir",
    );
  }
  const karst = join(root, "node_modules/karst");
  mkdirSync(karst, { recursive: true });
  const reactiveData = buildSync({
    entryPoints: [join(REPO, "packages/karst/src/exports/reactive-data/index.ts")],
    bundle: true,
    external: ["solid-js", "@solidjs/router", "@solidjs/web", "@solidjs/web/*"],
    nodePaths: [join(REPO, "node_modules/.pnpm/node_modules")],
    platform: "browser",
    format: "esm",
    target: "es2022",
    write: false,
    logLevel: "silent",
  });
  writeFileSync(
    join(karst, "package.json"),
    JSON.stringify({
      name: "karst",
      type: "module",
      exports: { "./reactive-data": "./reactive-data.js" },
    }),
  );
  writeFileSync(join(karst, "reactive-data.js"), reactiveData.outputFiles[0]!.contents);
  installedEcosystemRoot = root;
  return root;
}

// ── compiled images ──────────────────────────────────────────────────────────────────────────

async function compileImage(source: string, partitionBuilder?: EcosystemBundleBuilder) {
  const sources = [{ path: "app/main.tsx", source }];
  const membership = { authorImportableMembership: acceptedSourceAuthorImportableMembership() };
  const project = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...normalizeOptionsForDerive(membership),
  });
  const derived = await deriveProject(sources, {
    routing: undefined,
    ...membership,
    artifactPins: { programId: "s3", activationId: "s3" },
  });
  const preparation = prepareUiPlacementV1(project);
  const sourceRoster = deriveAuthenticatedAuthoredSiteRoster(project, {
    sessionId: "s3",
    walEpoch: "e",
    seq: 0,
    projectId: PROJECT_ID,
  });
  const input = await admittedNativeClientInput({
    project,
    authoredSiteRoster: sourceRoster,
    projectId: PROJECT_ID,
    admittedServerReferences: derived.nativeServerReferences,
    nativeSolidDataProjection: derived.nativeSolidDataCompileWitness,
    nativeRouterActions: derived.nativeRouterActions,
  });
  const library = await frozenClientLibraryFixture();
  const builder: EcosystemBundleBuilder =
    partitionBuilder ??
    Object.assign(
      async (options: Parameters<EcosystemBundleBuilder>[0]) =>
        (installedEcosystemBuilder ??= testEcosystemBundleBuilder(
          ecosystemRoot(),
          `b3:${"7".repeat(32)}`,
        ))(options),
      { library },
    );
  const emitted = await emitRevision(input.revision, builder);
  await attachNativeUiServerUnitsV1({
    revision: input.revision,
    owners: emitted.linkOwners,
    ecosystemBuilder: builder,
    ...(emitted.ecosystem === undefined ? {} : { ecosystem: emitted.ecosystem }),
  });
  const { browser, server } = await composeNativeUiEmissionV1({
    owners: emitted.linkOwners,
    entry: input.revision.entry,
    entryCarrier: input.revision.entryCarrier ?? input.revision.entry,
    sourceRoster,
    browser: emitted,
    runtimeSpecifier: "./runtime.js",
    ecosystemBuilder: builder,
  });
  const artifact = sealEmittedUiPlanV1({
    preparation,
    sourceRoster,
    browser,
    server,
    nativeData: input.nativeSolidDataOperations!,
  });
  const plan = artifact.plan as UiPlanV1;
  return { input, emitted, builder, sourceRoster, artifact, plan };
}
type Image = Awaited<ReturnType<typeof compileImage>>;

function signalPlanOf(
  facts: Image["emitted"]["signalFacts"],
  sourceTarget: ReturnType<typeof certifiedSourceTargetV1>,
  imageId: ReleaseImageId,
  predecessorImageId: ReleaseImageId | null,
) {
  return runtimeSignalPlanV1({
    revision: 1,
    sourceTarget,
    imageId,
    predecessorImageId,
    origins: facts.origins.map((origin) => ({
      originId: origin.originId,
      declarationSlot: origin.declarationSlot,
      declaration: { rosterId: sourceTarget.rosterId, ref: origin.declaration.ref },
      fingerprint: origin.fingerprint,
      transferable: origin.transferable,
      predecessor:
        predecessorImageId === null
          ? { kind: "none" as const, reason: "unmatched-target" as const }
          : {
              kind: "preserved" as const,
              originId: origin.originId,
              declarationSlot: origin.declarationSlot,
            },
    })),
    links: facts.links.map((link) => ({
      declarationSlot: link.declarationSlot,
      site: link.site,
      kind: link.kind,
      placement:
        link.placement.kind === "passed-children"
          ? { kind: "passed-children" as const, receiversSingleShot: false }
          : link.placement,
    })),
    untagged: [],
    moves: [],
  });
}

// The worker resolves `karst/reactive-data` from the installed runtime; the fixture bundler has no
// such package, so the server projection imports the source entry directly.
let stableInstalledRoot: string | undefined;
let catalogServerSource: string | undefined;
const REACTIVE_DATA_SOURCE = fileURLToPath(
  new URL("../../karst/src/exports/reactive-data/index.ts", import.meta.url),
);
function serverResolvable(artifact: Image["artifact"]): Image["artifact"] {
  const modules = artifact.serverModules as Record<string, string>;
  return {
    ...artifact,
    serverModules: Object.fromEntries(
      Object.entries(modules).map(([path, source]) => [
        path,
        source
          .replaceAll('"karst/reactive-data"', JSON.stringify(REACTIVE_DATA_SOURCE))
          .replaceAll('"karst/catalog"', JSON.stringify(catalogServerSource ?? "karst/catalog")),
      ]),
    ),
  };
}

/** The host's exact query envelope: the value paired with its metadata and, if asked, coverage. */
function queryEnvelope(input: {
  readonly queryKey: string;
  readonly serverReferenceId: string;
  readonly args: readonly unknown[];
  readonly value: unknown;
  readonly binding: string;
  readonly position?: string;
  readonly coverage?: {
    readonly request: QueryCoverageRequestV1;
    readonly evidence: InvocationCoverageV1;
  };
}): UiRenderReadResultV1 {
  const encoded = encodeTransportTuple(input.args);
  if (!encoded.ok) throw new Error("fixture args are not transport values");
  const metadata = createQueryResponseMetadataV3({
    queryKey: input.queryKey,
    sourceServerReferenceId: input.serverReferenceId,
    encodedArguments: encoded.encoded,
    binding: input.binding,
    head: { streamId: "stream:s3", position: input.position ?? "7" },
    value: input.value,
    ...(input.coverage === undefined
      ? { coverage: null }
      : { coverageRequest: input.coverage.request, coverage: input.coverage.evidence }),
  });
  if (metadata === undefined) throw new Error("fixture query metadata cannot encode");
  return {
    status: 200,
    // The host's success envelope always names its invocation; without it a browser read is refused.
    headers: [
      ["content-type", "application/json"],
      ["x-server-function-format", "8"],
      ["cache-control", "no-store"],
      ["x-karst-invocation-id", `inv:query:${input.binding}`],
      ["x-karst-query-binding", input.binding],
      ["x-karst-query-envelope", "3"],
    ],
    body: encoder.encode(JSON.stringify({ value: input.value, karstQuery: metadata })),
  };
}

/** Test-local host read: one managed query answered with its exact envelope. */
function querySnapshot(
  call: UiRenderReadCallV1,
  value: unknown,
  binding: string,
): UiRenderReadResultV1 {
  return queryEnvelope({
    queryKey: call.queryKey!,
    serverReferenceId: call.serverReferenceId,
    args: call.args,
    value,
    binding,
  });
}

interface Release {
  readonly label: string;
  /** The client revision's image: the cold module hash its application plan names. */
  readonly imageId: ReleaseImageId;
  /**
   * The server release image the host holds for `versionId`, from the server projection. Like the
   * product, it is a different identity from `imageId`; the host's grant carries this one.
   */
  readonly serverImageId: ReleaseImageId;
  readonly versionId: `b3:${string}`;
  readonly publication: BoundProjectPublication;
  readonly plan: UiPlanV1;
  readonly hydration: UiRenderHydrationV1;
  readonly renderer: Awaited<ReturnType<typeof bundleUiRenderer>>;
  record(seq: number): ProjectPromotionRecord;
}

function file(
  storageKey: string,
  servedPath: string,
  role: ProjectPublishedFile["role"],
  bytes: Uint8Array,
  encoding: "utf8" | "base64",
): ProjectPublishedFile {
  return Object.freeze({
    storageKey,
    servedPath,
    role,
    encoding,
    content:
      encoding === "utf8" ? new TextDecoder().decode(bytes) : Buffer.from(bytes).toString("base64"),
    digest: hashCanonicalId("b3:", bytes),
  }) as ProjectPublishedFile;
}

/** One publication from a compiled image; a successor carries its predecessor and changed slots. */
async function releaseOf(
  label: string,
  image: Image,
  css: string,
  predecessor?: {
    readonly image: Image;
    readonly release: Release;
    readonly slots: readonly string[];
  },
): Promise<Release> {
  const imageId = asReleaseImageId(image.emitted.cold.hash);
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: {
      sessionId: "s3",
      walEpoch: "e",
      seq: predecessor === undefined ? 0 : 1,
      projectId: PROJECT_ID,
    },
    acceptedRevisionId: `apr2_b3:${"2".repeat(32)}`,
    acceptedTransitionId: `apt3_b3:${"3".repeat(32)}`,
    ...(predecessor === undefined ? {} : { correspondenceId: `pci1_b3:${"7".repeat(32)}` }),
    rosterId: image.sourceRoster.rosterId,
  });
  const predecessorImageId = predecessor?.release.imageId ?? null;
  const modules = new Map<string, Uint8Array>();
  for (const module of [
    image.emitted.cold,
    image.emitted.library,
    ...(image.emitted.ecosystem === undefined ? [] : [image.emitted.ecosystem]),
    ...(image.emitted.ecosystem === undefined
      ? []
      : ((await image.builder.libraryModulesOf?.(image.emitted.ecosystem)) ?? [])),
    ...image.emitted.dynamicModules,
  ]) {
    modules.set(module.url, module.bytes);
  }
  const deltas: { slot: string; url: string; hash: string }[] = [];
  if (predecessor !== undefined) {
    const linked = await linkedDeltas(image.input.revision, image.emitted);
    for (const slot of predecessor.slots) {
      const delta = linked.get(slot as never);
      if (delta === undefined) throw new Error(`no delta for ${slot}`);
      if (delta.url !== clientModuleUrl(delta.hash))
        throw new Error("delta url is not content addressed");
      deltas.push({ slot, url: delta.url, hash: delta.hash });
      modules.set(delta.url, delta.bytes);
    }
    deltas.sort((left, right) => (left.slot < right.slot ? -1 : 1));
  }
  // As `publication-store.ts` derives it from the image's native data and serves it as a data file.
  const serverIdentitiesBytes =
    image.input.nativeSolidDataOperations === undefined
      ? undefined
      : encoder.encode(
          JSON.stringify(
            nativeServerIdentitiesV1(
              nativeSolidDataOperationsOf(image.input.nativeSolidDataOperations),
            ),
          ),
        );
  const serverIdentitiesHash =
    serverIdentitiesBytes === undefined ? undefined : hashCanonicalId("b3:", serverIdentitiesBytes);
  const revisionJson = encoder.encode(
    JSON.stringify({
      revision: 9,
      // Test-local publications use the compiled image as their execution-identity stand-in.
      compilerExecutionId: image.emitted.cold.hash,
      versionId: hashCanonicalId("b3:", encoder.encode(`version:${label}`)),
      projectId: PROJECT_ID,
      sourceOnly: { database: false, docker: false, schema: false, server: false, zero: false },
      library: [
        image.emitted.library,
        ...(image.emitted.ecosystem === undefined ? [] : [image.emitted.ecosystem]),
      ].map((module) => ({ url: module.url, hash: module.hash })),
      libraryBinding:
        image.emitted.ecosystem === undefined
          ? undefined
          : libraryBindingFromBytes(image.emitted.ecosystem.bytes),
      style: { styleId: hashCanonicalId("b3:", encoder.encode(css)) },
      sourceTarget,
      applicationPlan: currentClientApplicationPlanV1({
        revision: 1,
        sourceTarget,
        imageId,
        predecessorImageId,
        bindings: [],
        renames: [],
        disposals: [],
      }),
      signalPlan: signalPlanOf(
        image.emitted.signalFacts,
        sourceTarget,
        imageId,
        predecessorImageId,
      ),
      deltas,
      entry: image.input.revision.entry,
      cold: { url: image.emitted.cold.url, hash: image.emitted.cold.hash },
      ecosystemTouched: [...image.emitted.ecosystemTouched],
      predecessorImageId,
      removed: [],
      authoredImportTables: image.emitted.authoredImportTables,
      projectNamespaces: image.emitted.projectNamespaces,
      ...(image.emitted.nativeSingleFlightPublicationEmission === undefined
        ? {}
        : { singleFlightPublication: image.emitted.nativeSingleFlightPublicationEmission }),
      ...(serverIdentitiesHash === undefined
        ? {}
        : {
            serverIdentities: {
              url: clientDataUrl(serverIdentitiesHash),
              hash: serverIdentitiesHash,
            },
          }),
    }),
  );
  const versionId = hashCanonicalId("b3:", encoder.encode(`version:${label}`));
  const publicationRef = hashCanonicalId("pp1_b3:", encoder.encode(`publication:${label}`));
  const cssBytes = encoder.encode(css);
  const styleDigest = hashCanonicalId("b3:", cssBytes);
  const compileInputId = hashCanonicalId("sci2_b3:", encoder.encode(`compile:${label}`));
  const artifactId = hashCanonicalId("b3:", encoder.encode(`artifact:${label}`));
  // This fixture's CSS has only authored selectors; it has no generated utility rules.
  const styleIndexBytes = encoder.encode(
    JSON.stringify({
      epochId: styleDigest,
      utilityInsertionIndex: 0,
      rules: [],
    }),
  );
  const styleIndexDigest = hashCanonicalId("b3:", styleIndexBytes);
  const styleIndexPath = `assets/style-index.${styleIndexDigest.slice(3)}.json`;
  const files: ProjectPublishedFile[] = [
    file(
      "assets/client-revision.json",
      "/assets/client-revision.json",
      "client-manifest",
      revisionJson,
      "utf8",
    ),
    file(
      `assets/style.${artifactId.slice(3)}.css`,
      `/__karst/stylesheet/${styleDigest.slice(3)}`,
      "browser-asset",
      cssBytes,
      "utf8",
    ),
    file(styleIndexPath, `/${styleIndexPath}`, "browser-asset", styleIndexBytes, "utf8"),
    ...(serverIdentitiesHash === undefined || serverIdentitiesBytes === undefined
      ? []
      : [
          file(
            clientDataUrl(serverIdentitiesHash).slice(1),
            clientDataUrl(serverIdentitiesHash),
            "browser-asset",
            serverIdentitiesBytes,
            "utf8",
          ),
        ]),
    ...[...modules].map(([url, bytes]) =>
      file(url.slice(1), url, "client-module", bytes, "base64"),
    ),
  ];
  const index = Number.parseInt(hashCanonicalId("b3:", encoder.encode(label)).slice(3, 9), 16);
  const acceptedHead = Object.freeze({
    sessionId: "session",
    walEpoch: "wal",
    seq: index,
    projectId: PROJECT_ID,
  });
  const acceptedRevisionId = hashCanonicalId("apr2_b3:", encoder.encode(`revision:${label}`));
  const acceptedRecordId = hashCanonicalId("aprr3_b3:", encoder.encode(`record:${label}`));
  const checkpointDigest = hashCanonicalId("b3:", encoder.encode(`checkpoint:${label}`));
  const standIn = (name: string) => hashCanonicalId("b3:", encoder.encode(`${name}:${label}`));
  // The gateway reads only whether the server artifact carries a UI plan; this one stands in for it.
  const publishedFiles = Object.freeze(
    [...files, ...acceptedServerArtifactFiles(true)].sort((left, right) =>
      left.storageKey < right.storageKey ? -1 : left.storageKey > right.storageKey ? 1 : 0,
    ),
  );
  // An owned publication, as serving re-owns one from its posted delta. Digests the gateway does
  // not read are test-local stand-ins.
  const publication = ownPostedPublicationV1({
    receipt: {
      publicationRef,
      versionId,
      acceptedHead,
      acceptedRevisionId,
      projectId: PROJECT_ID,
      checkpointDigest,
      carrier: { path: "src/app.tsx", moduleId: "app" },
      clientImageId: imageId,
      coldModule: { url: image.emitted.cold.url, hash: image.emitted.cold.hash },
      styleAuthorityDigest: standIn("style-authority"),
      stylesheetGraph: {
        selectedEntries: [],
        graphId: "graph",
        compileInputId,
        artifactId,
        cssDigest: styleDigest,
      },
      compilerInputs: {
        installedGraphIdentity: standIn("installed-graph"),
        sortedRequestedSpecifiers: [],
        baseClientLibraryHash: standIn("base-library"),
        ecosystemCandidateDigest: null,
        ecosystemModuleHash: null,
        ecosystemModuleUrl: null,
        browserShellDigest: standIn("browser-shell"),
      },
      builderInputDigest: standIn("builder-input"),
      sourceOnly: { server: false, database: false, schema: false, zero: false, docker: false },
    },
    checkpoint: Object.freeze({
      projectAssets: Object.freeze([]),
      frozenSources: Object.freeze([]),
    }),
    material: Object.freeze({
      versionId,
      checkpointId: PROJECT_ID,
      files: publishedFiles,
      publicationDigest: publicationMaterialDigestOf(
        { versionId, checkpointId: PROJECT_ID },
        descriptorBlocksOf([], publishedFiles, []),
      ),
    }),
    environmentNames: [],
  });
  const receipt = publication.receipt;
  const renderer = await bundleUiRenderer({
    artifact: serverResolvable(image.artifact),
    plan: image.plan,
    input: image.input,
  } as unknown as CompiledUiProject);
  const serverModules = Object.entries(image.artifact.serverModules as Record<string, string>).sort(
    ([left], [right]) => (left < right ? -1 : 1),
  );
  const serverImageId = asReleaseImageId(
    hashCanonicalId("b3:", encoder.encode(JSON.stringify(serverModules))),
  );
  if (serverImageId === imageId)
    throw new Error("fixture server image must differ from the client image");
  return Object.freeze({
    label,
    imageId,
    serverImageId,
    versionId,
    publication,
    plan: image.plan,
    renderer,
    hydration: uiRenderHydrationOfPlanV1(image.plan),
    record(seq: number) {
      return Object.freeze({
        format: 1,
        promotionCursor: Object.freeze({ epoch: EPOCH, seq }),
        publicEnvironment: Object.freeze({}),
        acceptedHead,
        acceptedRevisionId,
        acceptedRecordId,
        checkpointDigest,
        publication,
        publicationReceipt: receipt,
        lifecycle: Object.freeze({
          generation: seq + 1,
          manifestDigest: hashCanonicalId("b3:", encoder.encode(`manifest:${label}`)),
          readinessDigest: hashCanonicalId("b3:", encoder.encode(`readiness:${label}`)),
          manifest: {},
          readiness: Object.freeze({}),
        }),
        browserRelease: Object.freeze({
          publicationRef,
          versionId,
          acceptedHead,
          acceptedRevisionId,
          acceptedRecordId,
          coldModule: Object.freeze({ url: image.emitted.cold.url, hash: image.emitted.cold.hash }),
          stylesheetGraph: receipt.stylesheetGraph,
          artifactDigests: receipt.artifactDigests,
        }),
      }) as unknown as ProjectPromotionRecord;
    },
  });
}

// ── test-local host and gateway ──────────────────────────────────────────────────────────────

interface Forwarded {
  readonly method: string;
  readonly path: string;
  readonly attempt: string | null;
  readonly body: string;
}

function controlledClock(): ProjectBootstrapClock & { advance(ms: number): void } {
  let now = 0;
  const timers = new Set<{ at: number; run: () => void }>();
  return {
    now: () => now,
    schedule(delayMs, callback) {
      const timer = { at: now + delayMs, run: callback };
      timers.add(timer);
      return () => {
        timers.delete(timer);
      };
    },
    advance(ms) {
      now += ms;
      for (const timer of [...timers].sort((left, right) => left.at - right.at)) {
        if (timer.at > now) continue;
        timers.delete(timer);
        timer.run();
      }
    },
  };
}

async function openProject(
  releases: readonly Release[],
  options: {
    /** Answer overrides per open call (index); `undefined` renders normally. */
    readonly answer?: (call: number, release: Release) => StandInPreShellAnswer | undefined;
    /** The grant's lowering list, e.g. one that omits the derived regions the server rendered. */
    readonly grantHydration?: (release: Release) => UiRenderHydrationV1;
    readonly clock?: ProjectBootstrapClock;
    /** Render-read override; `undefined` answers with the fixed query envelope. */
    readonly read?: (call: UiRenderReadCallV1) => Promise<UiRenderReadResultV1> | undefined;
    /** `/_server/data/` override for the host's function routes; `undefined` uses the default. */
    readonly data?: (request: Request, url: URL, body: string) => Promise<Response> | undefined;
    /** Rewrites the served SSR shell HTML, e.g. to add a server node that hydration cannot claim. */
    readonly html?: (html: string) => string;
  } = {},
) {
  const records = releases.map((release, seq) => release.record(seq));
  const opens: { versionId: string; url: string; reserved: boolean; attemptId: string }[] = [];
  const settles: { attemptId: string; outcome: string }[] = [];
  const forwards: Forwarded[] = [];
  /** Host-side order of query attachments and lease settlements. */
  const log: string[] = [];
  const queryCalls: UiRenderReadCallV1[] = [];
  /** The complete SSR HTML (shell, then every streamed chunk) each open produced. */
  const rendered: string[] = [];
  const refreshStreams: { refresh(): void }[] = [];
  /** Per open: break the host answer off with no terminal frame (a lost host), or fire the render deadline. */
  const cuts: (() => void)[] = [];
  const deadlines: AbortController[] = [];
  let queryValue = "loaded x";
  /**
   * The real host (`UiBootstrapHost`) selects by the request's `versionId` alone and pins
   * `serving.releaseImageIdFor(versionId)`, the server image; this stand-in does the same, so a
   * browser that compared the grant's image with its client revision's image would fail here too.
   */
  const hostRelease = (versionId: string): Release => {
    const release = releases.find((candidate) => candidate.versionId === versionId);
    if (release === undefined) throw new Error(`fixture host has no live version ${versionId}`);
    return release;
  };
  const application: ProjectBrowserApplicationAuthority = {
    async forward(_record, request, attemptId) {
      const url = new URL(request.url);
      const body = request.method === "GET" ? "" : await request.text();
      forwards.push({
        method: request.method,
        path: url.pathname,
        attempt: attemptId ?? null,
        body,
      });
      if (url.pathname.startsWith("/_server/data/")) {
        const answered = options.data?.(request, url, body);
        if (answered !== undefined) return answered;
      }
      if (url.pathname === "/_server/query-refresh") {
        log.push(`attach:${attemptId ?? "none"}`);
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const { bindings } = JSON.parse(body) as { bindings: string[] };
            // The multiplexed stream addresses every event by its binding's request index.
            const send = (type: "ready" | "refresh") =>
              bindings.forEach((_binding, index) => {
                controller.enqueue(
                  encoder.encode(`${JSON.stringify({ index, event: { type, generation: 1 } })}\n`),
                );
              });
            refreshStreams.push({ refresh: () => send("refresh") });
            send("ready");
          },
        });
        return new Response(stream, {
          headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" },
        });
      }
      if (request.method === "GET" && url.pathname.startsWith("/_server/data/")) {
        // The host's direct query read: the value plus the refresh binding for the new head.
        return new Response(JSON.stringify(queryValue), {
          headers: {
            "content-type": "application/json",
            "x-server-function-format": "8",
            "x-karst-invocation-id": `inv:t7:${String(forwards.length)}`,
            "x-karst-query-binding": `binding-${String(forwards.length)}`,
          },
        });
      }
      return new Response("no such fixture route", { status: 404 });
    },
    bootstrap: {
      /**
       * Streams the host answer as the real `UiBootstrapHost` does (S3B): NDJSON frames written as
       * the render produces them — the shell, each later Solid write, one terminal frame — read
       * back through the production frame reader.
       */
      async open(_record, request, signal): Promise<AsyncIterable<UiBootstrapFrameV1>> {
        const release = hostRelease(request.versionId);
        const attemptId = request.attemptId as UiBootstrapAttemptIdV1;
        opens.push({
          versionId: request.versionId,
          url: request.url,
          reserved: request.reserved,
          attemptId,
        });
        let answer!: ReadableStreamDefaultController<Uint8Array>;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            answer = controller;
          },
        });
        let ended = false;
        const deadline = new AbortController();
        deadlines.push(deadline);
        cuts.push(() => {
          if (ended) return;
          ended = true;
          answer.error(new Error("fixture host answer broke off"));
        });
        const write = (frame: UiBootstrapFrameV1): void => {
          if (ended) return;
          answer.enqueue(encoder.encode(encodeUiBootstrapFrameV1(frame)));
          if (frame.kind !== "shell" && frame.kind !== "chunk") {
            ended = true;
            answer.close();
          }
        };
        const override = options.answer?.(opens.length - 1, release);
        if (override !== undefined) {
          write({ ...override, attemptId } as UiBootstrapFrameV1);
          return readUiBootstrapFramesV1(body, attemptId);
        }
        const url = new URL(request.url);
        const pieces: string[] = [];
        void release.renderer
          .install()
          .render({
            url: request.url,
            hydration: release.hydration,
            signal,
            deadline: deadline.signal,
            sink: {
              shell(html, facts) {
                const served = options.html?.(html) ?? html;
                pieces.push(served);
                write({
                  kind: "shell",
                  attemptId,
                  releaseImageId: release.serverImageId,
                  uiPlanDigest: hashCanonicalId(
                    "b3:",
                    encoder.encode(JSON.stringify(release.plan)),
                  ),
                  clientScopeEpoch: hashCanonicalId(
                    "cse1_b3:",
                    encoder.encode(`epoch:${release.label}`),
                  ),
                  route: { pathname: url.pathname, search: url.search, routeId: facts.routeId },
                  hydration: (options.grantHydration?.(release) ??
                    release.hydration) as UiBootstrapShellFrame["hydration"],
                  hydrationScript: facts.hydrationScript,
                  headHtml: facts.headHtml,
                  html: served,
                });
              },
              chunk(html) {
                pieces.push(html);
                write({ kind: "chunk", attemptId, html });
              },
            },
            read: async (call) => {
              queryCalls.push(call);
              return options.read?.(call) ?? querySnapshot(call, queryValue, "binding-ssr");
            },
          })
          .then((outcome) => {
            if (outcome.kind === "complete") rendered.push(pieces.join(""));
            switch (outcome.kind) {
              case "unmatched":
                return write({ kind: "csr", attemptId, reason: "route-unmatched" });
              case "complete":
                return write({
                  kind: "final",
                  attemptId,
                  failedFragments: outcome.failedFragments,
                  handledErrors: outcome.handledErrors,
                });
              case "deadline":
                return write({
                  kind: "deadline",
                  attemptId,
                  failedFragments: outcome.failedFragments,
                  handledErrors: outcome.handledErrors,
                  pendingFragments: outcome.pendingFragments,
                });
              case "refused-after-shell":
                return write({
                  kind: "refused",
                  attemptId,
                  diagnostic: outcome.diagnostic,
                  boundary: outcome.boundary,
                  failedFragments: outcome.failedFragments,
                  handledErrors: outcome.handledErrors,
                });
              case "incomplete":
                return write({ kind: "incomplete", attemptId, diagnostic: outcome.diagnostic });
              default:
                console.error(`fixture render ${outcome.kind}: ${JSON.stringify(outcome)}`);
                throw new Error(`fixture render ${outcome.kind}`);
            }
          })
          .catch((error: unknown) => {
            if (!ended) {
              ended = true;
              answer.error(error);
            }
          });
        return readUiBootstrapFramesV1(body, attemptId);
      },
      async reserve(_record, request) {
        return {
          revision: 1,
          kind: "reserved",
          attemptId: request.attemptId,
          releaseImageId: hostRelease(request.versionId).serverImageId,
        };
      },
      async settle(_record, request) {
        settles.push({ attemptId: request.attemptId, outcome: request.outcome });
        log.push(`settle:${request.outcome}`);
      },
    },
  };
  const activity: ProjectActivityEventV1[] = [];
  const port = await reserveLoopbackPort();
  const events = createAuthoringEvents(() => undefined);
  const served = createServedRelease({ events });
  const gateway = createProjectBrowserGateway({
    events,
    browserOrigin: `http://127.0.0.1:${String(port)}`,
    shell: await projectShell(),
    application,
    ssr: true,
    emit: (event) => {
      activity.push(event);
    },
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  });
  const service = await startProjectBrowserService({ gateway, port });
  return {
    gateway,
    service,
    opens,
    settles,
    forwards,
    queryCalls,
    rendered,
    refreshStreams,
    log,
    activity,
    setQueryValue(value: string) {
      queryValue = value;
    },
    /** The open's host answer ends without a terminal frame: the document has no carrier. */
    cut(index: number) {
      cuts[index]!();
    },
    /** The render deadline fires for the open's render after its shell: the answer ends with the deadline frame. */
    expire(index: number) {
      deadlines[index]!.abort();
    },
    async promote(index: number) {
      const record = records[index]!;
      expect(await served.reopen(projectBrowserReopenRequest(record), { record })).toMatchObject({
        kind: "reopened",
      });
    },
    close: () => service.close(),
  };
}

let shellFlight: Promise<ProjectShellAssets> | undefined;
const shellRoot = mkdtempSync(join(tmpdir(), "karst-ssr-t7-shell-"));
function projectShell(): Promise<ProjectShellAssets> {
  shellFlight ??= (async () => {
    const built = await buildProjectBrowserBundle({
      assetsDirectory: shellRoot,
      manifestPath: join(shellRoot, "project-shell-assets.v5.json"),
    });
    const manifest = built.manifest as Record<
      | "stylesheet"
      | "uiStylesheet"
      | "highlighterJavascript"
      | "graphJavascript"
      | "programRuntimeJavascript"
      | "sansFontLatin"
      | "sansFontLatinExt",
      { file: string }
    >;
    return new ProjectShellAssets({
      javascript: built.result.outputFiles![0]!.contents,
      stylesheet: readFileSync(join(shellRoot, manifest.stylesheet.file)),
      uiStylesheet: readFileSync(join(shellRoot, manifest.uiStylesheet.file)),
      highlighterJavascript: readFileSync(join(shellRoot, manifest.highlighterJavascript.file)),
      graphJavascript: readFileSync(join(shellRoot, manifest.graphJavascript.file)),
      programRuntimeJavascript: readFileSync(
        join(shellRoot, manifest.programRuntimeJavascript.file),
      ),
      sansFontLatin: readFileSync(join(shellRoot, manifest.sansFontLatin.file)),
      sansFontLatinExt: readFileSync(join(shellRoot, manifest.sansFontLatinExt.file)),
    });
  })();
  return shellFlight;
}

// ── Chrome ───────────────────────────────────────────────────────────────────────────────────

interface Seen {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly navigation: boolean;
}

async function withPage<T>(
  run: (page: Page, seen: Seen[], errors: string[]) => Promise<T>,
): Promise<T> {
  const context = await newChromeContext();
  try {
    const page = await context.newPage();
    const seen: Seen[] = [];
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const messages: string[] = [];
    consoleOf.set(page, messages);
    page.on("console", (message) => messages.push(`${message.type()}: ${message.text()}`));
    page.on("request", (request: PlaywrightRequest) => {
      seen.push({
        url: request.url(),
        method: request.method(),
        headers: request.headers(),
        navigation: request.isNavigationRequest(),
      });
      // A virtual stream (feed, query refresh) is seen as its inner request, where its control
      // POST opens it.
      for (const open of streamMuxOpensOf(request))
        seen.push({
          url: new URL(open.path, request.url()).href,
          method: open.method,
          headers: { ...open.headers },
          navigation: false,
        });
    });
    // Record the parser-inserted server nodes before any module runs.
    // `__ssr.history` records every distinct text of the watched ids, from parser insertion on.
    await page.addInitScript(() => {
      const scope = globalThis as unknown as {
        __ssr: { draft?: Element; roots: number; history: string[] };
      };
      scope.__ssr = { roots: 0, history: [] };
      const last = new Map<string, string | null>();
      new MutationObserver(() => {
        const draft = document.getElementById("draft");
        if (draft !== null && scope.__ssr.draft === undefined) scope.__ssr.draft = draft;
        for (const id of ["count", "pending", "summary", "slow"]) {
          const text = document.getElementById(id)?.textContent ?? null;
          if (text === null || last.get(id) === text) continue;
          last.set(id, text);
          scope.__ssr.history.push(`${id}:${text}`);
        }
      }).observe(document, { subtree: true, childList: true, characterData: true });
    });
    return await run(page, seen, errors);
  } finally {
    await context.close();
  }
}

const consoleOf = new WeakMap<Page, string[]>();

const history = (page: Page, id: string) =>
  page.evaluate(
    (key) =>
      (globalThis as unknown as { __ssr: { history: string[] } }).__ssr.history
        .filter((entry) => entry.startsWith(`${key}:`))
        .map((entry) => entry.slice(key.length + 1)),
    id,
  );

async function settled(page: Page, label: string): Promise<void> {
  try {
    await page.waitForFunction(
      (expected) => {
        const main = document.querySelector("div[data-project-application]");
        return (
          main !== null &&
          !main.hasAttribute("inert") &&
          document.getElementById("label")?.textContent === expected
        );
      },
      label,
      { timeout: 30_000 },
    );
  } catch (error) {
    const dump = await page
      .evaluate(() => ({
        main: document.querySelector("div[data-project-application]")?.outerHTML.slice(0, 1500),
        notice: document.querySelector("output[data-project-diagnostic]")?.textContent,
        body: document.body?.textContent?.slice(0, 500),
      }))
      .catch(() => undefined);
    throw new Error(
      `page did not settle on ${label}: ${JSON.stringify({ dump, console: consoleOf.get(page) })}`,
      { cause: error },
    );
  }
}

async function state(page: Page) {
  return page.evaluate(() => {
    const scope = globalThis as unknown as { __ssr: { draft?: Element }; __mounts?: number };
    const count = (id: string) => document.querySelectorAll(`[id="${id}"]`).length;
    return {
      draftKept:
        scope.__ssr.draft !== undefined && scope.__ssr.draft === document.getElementById("draft"),
      hosts: document.querySelectorAll("[data-app-host]").length,
      ssrRoots: document.querySelectorAll("[data-ssr-root]").length,
      ssrLinks: document.querySelectorAll("link[data-release-stylesheet]").length,
      adoptedSheets: document.adoptedStyleSheets.length,
      sheetText: document.adoptedStyleSheets.map((sheet) =>
        [...sheet.cssRules].map((rule) => rule.cssText).join(" "),
      ),
      labelColor: getComputedStyle(document.getElementById("label")!).color,
      counts: Object.fromEntries(
        ["label", "draft", "echo", "theme", "inc", "shared", "probe"].map((id) => [id, count(id)]),
      ),
      mounts: scope.__mounts ?? 0,
      theme: document.getElementById("theme")?.textContent ?? null,
      notice: document.querySelector("output[data-project-diagnostic]")?.textContent ?? null,
    };
  });
}

const page = (
  label: string,
  extra = "",
) => `import { createSignal, createContext, useContext, createMemo, onSettled } from "solid-js";
const Theme = createContext("light");
export function Editor() { const [draft, setDraft] = createSignal("draft");
  return <label><input id="draft" value={draft()} onInput={(event) => setDraft(event.currentTarget.value)} /><output id="echo">{draft()}</output></label>; }
export function ThemeReader() { return <span id="theme">{useContext(Theme)}</span>; }
export function Probe() {
  onSettled(() => { if (typeof document !== "undefined") { const scope = window as unknown as { __mounts?: number }; scope.__mounts = (scope.__mounts ?? 0) + 1; } });
  return <i id="probe">probe</i>; }
export function Async() { const value = createMemo(async () => "async ready"); return <section id="async">{value()}</section>; }
export default function App() { const [count, setCount] = createSignal(0);
  return <main><h1 id="label">${label}</h1><Editor /><Theme value="dark"><ThemeReader /></Theme><em id="shared">{count()}</em>
    <button id="inc" onClick={() => setCount(count() + 1)}>inc</button><Probe /><Async />${extra}</main>; }`;

// The query is read directly in JSX, or (`inMemo`) inside `createMemo`. A memo with a serialized
// value is replayed under Solid's `subFetch`, which swaps `globalThis.Promise` for an inert mock
// while the live-query driver checks the hydrated entry.
const queryPage = (label: string, inMemo = false) => `import { query } from "@solidjs/router";
import { Loading${inMemo ? ", createMemo" : ""} } from "solid-js";
import { withLiveRefresh } from "karst/reactive-data";
async function load(name: string) { "use server"; return "server " + name; }
const summary = withLiveRefresh(query(load, "summary"));
export function Summary() { ${
  inMemo
    ? 'const text = createMemo(() => summary("x")); return <p id="summary">{text()}</p>;'
    : 'return <p id="summary">{summary("x")}</p>;'
} }
export default function App() { return <main><h1 id="label">${label}</h1><Loading fallback={<i>wait</i>}><Summary /></Loading></main>; }`;

// A query read the capture never sees: a child given the query as a prop calls it natively, so it
// takes its hydrated entry with no fetch and keeps no key. Successors change `Title` alone.
const propQueryPage = (label: string) => `import { query } from "@solidjs/router";
import { createMemo, Loading } from "solid-js";
async function load(name: string) { "use server"; return "server " + name; }
const plain = query(load, "plain");
export function Title() { return <h1 id="label">${label}</h1>; }
export function Plain(props: { read: (name: string) => Promise<string> }) {
  const value = createMemo(() => props.read("x")); return <p id="plain">{value()}</p>; }
export default function App() { return <main><Title /><Loading fallback={<i>wait</i>}><Plain read={plain} /></Loading></main>; }`;

// A key the server serialized that the client reads only later, with no navigation: a server-only
// branch reads the query (`Warm`), so the hydration payload holds its entry while no hydrating read
// takes it, and a section the page opens later reads it natively. Successors change `Title` alone.
const warmQueryPage = (label: string) => `import { query } from "@solidjs/router";
import { isServer } from "@solidjs/web";
import { createMemo, createSignal, Loading, Show } from "solid-js";
async function load(name: string) { "use server"; return "server " + name; }
const plain = query(load, "plain");
const [open, setOpen] = createSignal(false);
export function Title() { return <h1 id="label">${label}</h1>; }
export function Warm(props: { read: (name: string) => Promise<string> }) {
  if (isServer) void props.read("x"); return null; }
export function Plain(props: { read: (name: string) => Promise<string> }) {
  const value = createMemo(() => props.read("x")); return <p id="plain">{value()}</p>; }
export default function App() { return <main><Title /><Warm read={plain} />
  <button id="open" onClick={() => setOpen(true)}>open</button>
  <Show when={open()}><Loading fallback={<i>wait</i>}><Plain read={plain} /></Loading></Show></main>; }`;

// The fragment fails only in the server render: the browser renders it fresh at its boundary.
const flakyPage = (label: string) => `import { Loading, createMemo } from "solid-js";
export function Flaky() { const value = createMemo(async () => { await Promise.resolve();
  if (typeof document === "undefined") throw new Error("server fragment failed"); return "fresh"; });
  return <p id="flaky">{value()}</p>; }
export default function App() { return <main><h1 id="label">${label}</h1><Loading fallback={<i id="wait">wait</i>}><Flaky /></Loading></main>; }`;

// A hydrated live-query section beside a fragment that fails only in the server render and whose
// fresh client render reads a live query too. Its effect counts its runs.
const flakyQueryPage = (label: string) => `import { query } from "@solidjs/router";
import { createEffect, createMemo, Loading } from "solid-js";
import { withLiveRefresh } from "karst/reactive-data";
async function load(name: string) { "use server"; return "server " + name; }
const section = withLiveRefresh(query(load, "section"));
export function Steady() { const value = createMemo(() => section("steady")); return <p id="steady">{value()}</p>; }
export function Flaky() { const value = createMemo(() => section("flaky"));
  const gate = createMemo(async () => { await Promise.resolve();
    if (typeof document === "undefined") throw new Error("server fragment failed"); return "fresh"; });
  createEffect(() => value(), () => { const scope = globalThis as unknown as { __flakyEffects?: number };
    scope.__flakyEffects = (scope.__flakyEffects ?? 0) + 1; });
  return <div><p id="flaky">{gate()}</p><p id="flaky-read">{value()}</p></div>; }
export default function App() { return <main><h1 id="label">${label}</h1>
  <Loading fallback={<i>wait</i>}><Steady /></Loading><Loading fallback={<i id="wait">wait</i>}><Flaky /></Loading></main>; }`;

// One managed query, one action with an optimistic `add` prediction over it.
const optimisticPage = (
  label: string,
) => `import { action, query, useAction } from "@solidjs/router";
import { Loading } from "solid-js";
import { createOptimisticView, withLiveRefresh, withOptimism } from "karst/reactive-data";
async function countItems(): Promise<number> { "use server"; return 1; }
async function addItem(): Promise<number> { "use server"; return 2; }
const total = withLiveRefresh(query(countItems, "total"));
export const add = withOptimism(action(addItem, "add"), { updates: [
  { query: total, args: (_args) => [], predict: (_args) => [{ op: "add", by: 1 }] },
] });
export function Counter() {
  const view = createOptimisticView(total, () => []);
  const run = useAction(add);
  return <section><p id="count">{String(view.value())}</p><p id="pending">{String(view.pending().length)}</p>
    <button id="add" onClick={() => { void run(); }}>add</button></section>;
}
export default function App() { return <main><h1 id="label">${label}</h1><Loading fallback={<i>wait</i>}><Counter /></Loading></main>; }`;

// One managed keyed list, one action with an optimistic `remove` prediction over it.
const optimisticListPage = (
  label: string,
) => `import { action, query, useAction } from "@solidjs/router";
import { For, Loading } from "solid-js";
import { createOptimisticView, withLiveRefresh, withOptimism } from "karst/reactive-data";
async function listItems(): Promise<{ id: number; title: string }[]> { "use server"; return []; }
async function removeItem(id: number): Promise<number> { "use server"; return id; }
const items = withLiveRefresh(query(listItems, "items"));
export const remove = withOptimism(action(removeItem, "remove"), { updates: [
  { query: items, args: (_args) => [], predict: ([id]) => [{ op: "remove", key: id }] },
] });
export function Items() {
  const view = createOptimisticView(items, () => [], { key: "id" });
  const run = useAction(remove);
  return <section><ul id="items"><For each={view.rows()}>{(row) => <li>{row.data.title}</li>}</For></ul>
    <p id="count">{String(view.rows().length)}</p><p id="pending">{String(view.pending().length)}</p>
    <button id="remove" onClick={() => { void run(1); }}>remove</button></section>;
}
export default function App() { return <main><h1 id="label">${label}</h1><Loading fallback={<i>wait</i>}><Items /></Loading></main>; }`;

// Two routes linked by plain anchors, which the Router intercepts. The installed Router 2
// (2.0.0-next.31) exports no `<A>` component.
const routesPage = (label: string) => `import { createRouter } from "@solidjs/router";
export function Home() { return <main><h1 id="label">${label}</h1><a id="go" href="/about">about</a></main>; }
export function About() { return <main><h1 id="label">about</h1><a id="back" href="/">home</a></main>; }
const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/about", component: About }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }`;

// Each page names its document title through `@solidjs/meta`.
const titlePage = (label: string) => `import { createRouter } from "@solidjs/router";
import { Title } from "@solidjs/meta";
export function Home() { return <main><Title>Home title</Title><h1 id="label">${label}</h1><a id="go" href="/about">about</a></main>; }
export function About() { return <main><Title>About title</Title><h1 id="label">about</h1><a id="back" href="/">home</a></main>; }
const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/about", component: About }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }`;

// An early query beside a sibling whose read the host holds.
const gatedPage = (label: string) => `import { query } from "@solidjs/router";
import { Loading } from "solid-js";
import { withLiveRefresh } from "karst/reactive-data";
async function load(name: string) { "use server"; return "server " + name; }
async function loadSlow(name: string) { "use server"; return "slow " + name; }
const summary = withLiveRefresh(query(load, "summary"));
const slow = withLiveRefresh(query(loadSlow, "slow"));
export function Summary() { return <p id="summary">{summary("x")}</p>; }
export function Slow() { return <p id="slow">{slow("y")}</p>; }
export default function App() { return <main><h1 id="label">${label}</h1>
  <Loading fallback={<i>wait</i>}><Summary /></Loading><Loading fallback={<i>wait</i>}><Slow /></Loading></main>; }`;

// S3B streamed sections: two managed reads the test answers separately (`sectionReads`), an
// input outside both, a live memo inside the second, a managed action and a Router link. With
// `flaky`, a third section fails in the server render only. Each read goes through a memo, so its
// `Loading` suspends and streams as a fragment; a read placed directly in JSX does not suspend
// the boundary (its value streams as serialized data into a shell rendered without a fallback).
// With `r11`, the first section sits in a `Show` a button toggles, a button navigates to `/about`
// programmatically, and the first section and `About` record each browser run (`r11Runs`).
const streamPage = (
  label: string,
  flaky = false,
  r11 = false,
) => `import { action, createRouter, query, useAction${r11 ? ", useNavigate" : ""} } from "@solidjs/router";
import { createMemo, createSignal, Loading${r11 ? ", Show" : ""} } from "solid-js";
import { withLiveRefresh } from "karst/reactive-data";
async function load(name: string) { "use server"; return "server " + name; }
async function save(): Promise<number> { "use server"; return 1; }
const section = withLiveRefresh(query(load, "section"));
const saveAction = action(save, "save");${
  r11
    ? `
function ran(name: string) {
  if (typeof document === "undefined") return;
  const runs = JSON.parse(window.sessionStorage.getItem("r11-runs") || "[]");
  runs.push(name + "@" + String(window.performance.timeOrigin));
  window.sessionStorage.setItem("r11-runs", JSON.stringify(runs));
}`
    : ""
}
export function Editor() { const [draft, setDraft] = createSignal("draft");
  return <label><input id="draft" value={draft()} onInput={(event) => setDraft(event.currentTarget.value)} /><output id="echo">{draft()}</output></label>; }
export function Title() { return <h1 id="label">${label}</h1>; }
${r11 ? 'export function FirstProbe() { ran("first"); return <b id="first-probe" />; }\n' : ""}export function First() { const value = createMemo(() => section("first")); return <p id="first">{value()}</p>; }
export function Second() { const value = createMemo(() => section("second"));
  const [bumps, setBumps] = createSignal(0); const doubled = createMemo(() => bumps() * 2);
  return <div><p id="second">{value()}</p><button id="bump" onClick={() => setBumps(bumps() + 1)}>bump</button><output id="doubled">{doubled()}</output></div>; }
export function Flaky() { const value = createMemo(async () => { await Promise.resolve();
  if (typeof document === "undefined") throw new Error("server fragment failed"); return "fresh"; });
  return <p id="flaky">{value()}</p>; }
export function Home() { const run = useAction(saveAction);${
  r11
    ? `
  const navigate = useNavigate(); const [shown, setShown] = createSignal(true);`
    : ""
}
  return <main><Title /><Editor /><a id="go" href="/about">about</a>
    <button id="save" onClick={() => { void run().catch(() => {}); }}>save</button>${
      r11
        ? `
    <button id="toggle" onClick={() => setShown(!shown())}>toggle</button>
    <button id="nav" onClick={() => navigate("/about")}>navigate</button>
    <Show when={shown()}><Loading fallback={<i id="wait-first">wait</i>}><FirstProbe /><First /></Loading></Show>`
        : `
    <Loading fallback={<i id="wait-first">wait</i>}><First /></Loading>`
    }
    <Loading fallback={<i id="wait-second">wait</i>}><Second /></Loading>${
      flaky ? '\n    <Loading fallback={<i id="wait">wait</i>}><Flaky /></Loading>' : ""
    }</main>; }
export function About() {${r11 ? ' ran("about");' : ""} return <main><h1 id="label">about</h1></main>; }
const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/about", component: About }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }`;
const memoAbovePage = (label: string) =>
  streamPage(label)
    .replace(
      "export function Home() { const run = useAction(saveAction);",
      'export function Home() { const run = useAction(saveAction); const firstValue = createMemo(() => section("first"));',
    )
    .replace(
      '<Loading fallback={<i id="wait-first">wait</i>}><First /></Loading>',
      '<Loading fallback={<i id="wait-first">wait</i>}><p id="first">{firstValue()}</p></Loading>',
    );
/** `streamPage(label, flaky, true)`'s browser runs of `First` and `About`, each `name@<document timeOrigin>`. */
const r11Runs = (tab: Page) =>
  tab.evaluate(() => JSON.parse(sessionStorage.getItem("r11-runs") ?? "[]") as string[]);
const TITLE = "app/main.tsx#Title";

/**
 * Host reads for `streamPage`: the first read of each `held` section waits until the test answers
 * it (`answer`), answers with the host's KST_ACTION_DURING_RENDER authority refusal (`refuse`) or with a server
 * function's KST_SERVER_DEADLINE_EXCEEDED handler deadline in the host's shape, a user fault (`fault`); every other
 * read answers at once with `<name> ready`.
 */
type HeldAnswer = "answer" | "refuse" | "fault";
function sectionReads(held: readonly string[]) {
  const gates = new Map<
    string,
    {
      reached: Promise<void>;
      reach(): void;
      release(answer: HeldAnswer): void;
      answered: Promise<HeldAnswer>;
    }
  >();
  const gate = (name: string) => {
    let entry = gates.get(name);
    if (entry === undefined) {
      let reach!: () => void;
      const reached = new Promise<void>((resolve) => {
        reach = resolve;
      });
      let release!: (answer: HeldAnswer) => void;
      const answered = new Promise<HeldAnswer>((resolve) => {
        release = resolve;
      });
      entry = { reached, reach, release, answered };
      gates.set(name, entry);
    }
    return entry;
  };
  const pending = new Set(held);
  return {
    async read(call: UiRenderReadCallV1): Promise<UiRenderReadResultV1> {
      const name = String(call.args[0]);
      if (pending.delete(name)) {
        const entry = gate(name);
        entry.reach();
        const answer = await entry.answered;
        if (answer === "fault") {
          return {
            status: 504,
            headers: [
              ["content-type", "application/json"],
              ["x-server-function-format", "8"],
              ["cache-control", "no-store"],
              ["x-server-function-error", "true"],
            ],
            body: encoder.encode(
              JSON.stringify({
                ok: false,
                code: "KST_SERVER_DEADLINE_EXCEEDED",
                fault: "user",
                message: "module invocation exceeded deadlineMs=5000",
              }),
            ),
          };
        }
        if (answer === "refuse") {
          return {
            status: 403,
            headers: [
              ["content-type", "application/json"],
              ["x-server-function-format", "8"],
              ["cache-control", "no-store"],
              ["x-server-function-error", "true"],
            ],
            body: encoder.encode(
              JSON.stringify({
                ok: false,
                code: "KST_ACTION_DURING_RENDER",
                fault: "user",
                message: "Managed operation invoked during UI rendering",
                repair: {
                  id: "move-managed-operation-out-of-render",
                  params: { referenceId: call.serverReferenceId },
                },
              }),
            ),
          };
        }
      }
      return querySnapshot(call, `${name} ready`, `binding-${name}`);
    },
    reached: (name: string) => gate(name).reached,
    answer: (name: string) => gate(name).release("answer"),
    refuse: (name: string) => gate(name).release("refuse"),
    fault: (name: string) => gate(name).release("fault"),
    releaseAll() {
      for (const entry of gates.values()) entry.release("answer");
    },
  };
}

// Whole-versus-progressive parity: two query sections, a section that fails only in the server
// render (recovered in the browser), an authored error owner inside a section, an input outside
// every section and a live memo. Each server section owner records its disposal in
// `__parityDisposed`.
const parityPage = (label: string) => `import { query } from "@solidjs/router";
import { Errored, Loading, createMemo, createSignal, onCleanup } from "solid-js";
import { withLiveRefresh } from "karst/reactive-data";
async function load(name: string) { "use server"; return "server " + name; }
const section = withLiveRefresh(query(load, "section"));
function disposedOnServer(name: string) {
  onCleanup(() => { if (typeof document === "undefined") (globalThis as { __parityDisposed?: string[] }).__parityDisposed?.push(name); });
}
export function Editor() { const [draft, setDraft] = createSignal("draft");
  return <label><input id="draft" value={draft()} onInput={(event) => setDraft(event.currentTarget.value)} /><output id="echo">{draft()}</output></label>; }
export function First() { disposedOnServer("first"); const value = createMemo(() => section("first")); return <p id="first">{value()}</p>; }
export function Second() { disposedOnServer("second"); const value = createMemo(() => section("second"));
  const [bumps, setBumps] = createSignal(0); const doubled = createMemo(() => bumps() * 2);
  return <div><p id="second">{value()}</p><button id="bump" onClick={() => setBumps(bumps() + 1)}>bump</button><output id="doubled">{doubled()}</output></div>; }
export function Flaky() { disposedOnServer("flaky"); const value = createMemo(async () => { await Promise.resolve();
  if (typeof document === "undefined") throw new Error("server fragment failed"); return "fresh"; });
  return <p id="flaky">{value()}</p>; }
export function Owned() { disposedOnServer("owned"); const value = createMemo(async () => { await Promise.resolve(); throw new Error("authored failure"); });
  return <p id="owned-value">{value()}</p>; }
export default function App() { return <main><h1 id="label">${label}</h1><Editor />
  <Loading fallback={<i id="wait-first">wait</i>}><First /></Loading>
  <Loading fallback={<i id="wait-second">wait</i>}><Second /></Loading>
  <Loading fallback={<i id="wait-flaky">wait</i>}><Flaky /></Loading>
  <Loading fallback={<i id="wait-owned">wait</i>}><Errored fallback={() => <b id="owned">owned</b>}><Owned /></Errored></Loading></main>; }`;

const APP = "app/main.tsx#App";
const cssFor = (rgb: string) => `#label{color:rgb(${rgb})}`;

let v1: Release;
let v2: Release;
let v3: Release;
let q1: Release;
let q2: Release;
let qm: Release;
let f1: Release;
let f2: Release;
let o1: Release;
let ol1: Release;
let r1: Release;
let g1: Release;
let s1: Release;
let ma1: Release;
let s2: Release;
let sf1: Release;
let fq1: Release;
let sr1: Release;
let p1: Release;
let t1: Release;

beforeAll(async () => {
  const [
    i1,
    i2,
    i3,
    iq1,
    iq2,
    if1,
    iqm,
    if2,
    io1,
    ir1,
    ig1,
    iol1,
    is1,
    is2,
    isf1,
    ifq1,
    isr1,
    ip1,
  ] = await Promise.all([
    compileImage(page("v1")),
    compileImage(page("v2")),
    compileImage(page("v3")),
    compileImage(queryPage("q1")),
    compileImage(queryPage("q2")),
    compileImage(flakyPage("f1")),
    compileImage(queryPage("qm", true)),
    compileImage(flakyPage("f2")),
    compileImage(optimisticPage("o1")),
    compileImage(routesPage("r1")),
    compileImage(gatedPage("g1")),
    compileImage(optimisticListPage("ol1")),
    compileImage(streamPage("s1")),
    compileImage(streamPage("s2")),
    compileImage(streamPage("sf1", true)),
    compileImage(flakyQueryPage("fq1")),
    compileImage(streamPage("sr1", false, true)),
    compileImage(parityPage("p1")),
  ]);
  ma1 = await releaseOf("ma1", await compileImage(memoAbovePage("ma1")), cssFor("55, 56, 57"));
  t1 = await releaseOf("t1", await compileImage(titlePage("t1")), cssFor("58, 59, 60"));
  p1 = await releaseOf("p1", ip1!, cssFor("52, 53, 54"));
  sr1 = await releaseOf("sr1", isr1!, cssFor("49, 50, 51"));
  fq1 = await releaseOf("fq1", ifq1!, cssFor("46, 47, 48"));
  s1 = await releaseOf("s1", is1!, cssFor("37, 38, 39"));
  s2 = await releaseOf("s2", is2!, cssFor("40, 41, 42"), {
    image: is1!,
    release: s1,
    slots: [TITLE],
  });
  sf1 = await releaseOf("sf1", isf1!, cssFor("43, 44, 45"));
  f1 = await releaseOf("f1", if1!, cssFor("16, 17, 18"));
  f2 = await releaseOf("f2", if2!, cssFor("22, 23, 24"), {
    image: if1!,
    release: f1,
    slots: [APP],
  });
  o1 = await releaseOf("o1", io1!, cssFor("25, 26, 27"));
  ol1 = await releaseOf("ol1", iol1!, cssFor("34, 35, 36"));
  r1 = await releaseOf("r1", ir1!, cssFor("28, 29, 30"));
  g1 = await releaseOf("g1", ig1!, cssFor("31, 32, 33"));
  qm = await releaseOf("qm", iqm!, cssFor("19, 20, 21"));
  v1 = await releaseOf("v1", i1!, cssFor("1, 2, 3"));
  v2 = await releaseOf("v2", i2!, cssFor("4, 5, 6"), { image: i1!, release: v1, slots: [APP] });
  v3 = await releaseOf("v3", i3!, cssFor("7, 8, 9"), { image: i2!, release: v2, slots: [APP] });
  // q1 imports the router: its library differs from v1's, so v1 → q1 needs an exact reload.
  q1 = await releaseOf("q1", iq1!, cssFor("10, 11, 12"), {
    image: i1!,
    release: v1,
    slots: [APP],
  });
  q2 = await releaseOf("q2", iq2!, cssFor("13, 14, 15"), {
    image: iq1!,
    release: q1,
    slots: [APP],
  });
}, 600_000);

afterAll(() => {
  rmSync(shellRoot, { recursive: true, force: true });
  if (installedEcosystemRoot !== undefined)
    rmSync(installedEcosystemRoot, { recursive: true, force: true });
  if (stableInstalledRoot !== undefined)
    rmSync(stableInstalledRoot, { recursive: true, force: true });
});

const eventsOf = <K extends ProjectActivityEventV1["kind"]>(
  activity: readonly ProjectActivityEventV1[],
  kind: K,
) =>
  activity.filter(
    (event): event is Extract<ProjectActivityEventV1, { kind: K }> => event.kind === kind,
  );

const attemptOf = (seen: Seen[], path: string) =>
  seen
    .filter((request) => new URL(request.url).pathname === path)
    .map((request) => request.headers[ATTEMPT_HEADER] ?? null);

/**
 * Installed Router and the catalog donor built with release options (dependencies bundled except
 * Solid); Helm is the installed-authority fixture's stand-in. Publications and host remain local,
 * so these cases qualify compiler/shell delivery, not an installed-release product journey.
 */
let stableLibrariesFlight:
  | Promise<{
      partitionA: LibraryPartition;
      partitionB: LibraryPartition;
      builderA: EcosystemBundleBuilder;
      router: Release;
      imported: Release;
      removed: Release;
      readded: Release;
      replacement: Release;
      after: Release;
    }>
  | undefined;
function stableLibraries() {
  return (stableLibrariesFlight ??= (async () => {
    const root = (stableInstalledRoot = mkdtempSync(
      join(tmpdir(), "karst-stable-library-browser-"),
    ));
    await installTestReleasePackages(root);
    await installTestBuiltCatalog(root);
    await installTestDependencies(root, TEST_KARST_SOLID_PEER_EDGES);
    catalogServerSource = join(root, "node_modules/karst/dist/catalog/server.js");
    const library = await frozenClientLibraryFixture();
    const disk = diskFileStore();
    const catalog = await resolveImport(disk, "karst/catalog", root, "import");
    if (catalog.kind !== "file")
      throw new Error(`karst/catalog does not resolve: ${JSON.stringify(catalog)}`);
    // Each partition's catalog file is marked, so the two partitions differ only there.
    const partition = (label: string) =>
      compileLibraryPartition({
        library,
        compiler: "source-checkout",
        source: {
          root,
          files: {
            ...disk,
            readFile: async (path) =>
              path !== catalog.path
                ? disk.readFile(path)
                : encoder.encode(
                    new TextDecoder().decode(await disk.readFile(path)) +
                      `\nglobalThis.__stableCatalogPartition = ${JSON.stringify(label)};\n`,
                  ),
          },
        },
      });
    const partitionA = await partition("A");
    const partitionB = await partition("B");
    const builder = (partition: LibraryPartition): EcosystemBundleBuilder =>
      Object.assign(
        async (options: Parameters<EcosystemBundleBuilder>[0]) =>
          libraryPartitionLink(partition, options.specifiers).module,
        {
          library,
          libraryModulesOf: async (link: Parameters<typeof libraryLinkModules>[1]) =>
            libraryLinkModules(partition, link),
        },
      );
    const a = builder(partitionA),
      b = builder(partitionB);
    const importedPage = (label: string) =>
      'import { Button } from "karst/catalog";\n' +
      page(label, '<Button id="catalog-button">library</Button>');
    const routerSource = routesPage("router-only")
      .replace("{ createRouter }", "{ createRouter, query }")
      .replace(
        "Home() { return",
        'Home() { if (typeof document !== "undefined") globalThis.__stableRouterQuery = query; return',
      );
    const [routerImage, importedImage, removedImage, readdedImage, replacementImage, afterImage] =
      await Promise.all([
        compileImage(routerSource, a),
        compileImage(importedPage("imported"), a),
        compileImage(page("removed"), a),
        compileImage(importedPage("readded"), a),
        compileImage(importedPage("replacement"), b),
        compileImage(importedPage("after"), b),
      ]);
    const router = await releaseOf("stable-router", routerImage!, cssFor("1, 2, 3"));
    const imported = await releaseOf("stable-imported", importedImage!, cssFor("1, 2, 3"));
    const removed = await releaseOf("stable-removed", removedImage!, cssFor("1, 2, 3"), {
      image: importedImage!,
      release: imported,
      slots: [APP],
    });
    const readded = await releaseOf("stable-readded", readdedImage!, cssFor("1, 2, 3"), {
      image: removedImage!,
      release: removed,
      slots: [APP],
    });
    const replacement = await releaseOf(
      "stable-replacement",
      replacementImage!,
      cssFor("1, 2, 3"),
      { image: readdedImage!, release: readded, slots: [APP] },
    );
    const after = await releaseOf("stable-after", afterImage!, cssFor("1, 2, 3"), {
      image: replacementImage!,
      release: replacement,
      slots: [APP],
    });
    return {
      partitionA,
      partitionB,
      builderA: a,
      router,
      imported,
      removed,
      readded,
      replacement,
      after,
    };
  })());
}

/** `warmQueryPage` before and after a `Title` edit, linked against partition A's Router. */
let warmQueryFlight: Promise<readonly [Release, Release]> | undefined;
function warmQueryReleases() {
  return (warmQueryFlight ??= (async () => {
    const { builderA } = await stableLibraries();
    const [first, second] = await Promise.all([
      compileImage(warmQueryPage("wq1"), builderA),
      compileImage(warmQueryPage("wq2"), builderA),
    ]);
    const wq1 = await releaseOf("wq1", first!, cssFor("1, 2, 3"));
    const wq2 = await releaseOf("wq2", second!, cssFor("1, 2, 3"), {
      image: first!,
      release: wq1,
      slots: [TITLE],
    });
    return [wq1, wq2] as const;
  })());
}

/** `propQueryPage` before and after a `Title` edit, linked against partition A's Router. */
let propQueryFlight: Promise<readonly [Release, Release]> | undefined;
function propQueryReleases() {
  return (propQueryFlight ??= (async () => {
    const { builderA } = await stableLibraries();
    const [first, second] = await Promise.all([
      compileImage(propQueryPage("pq1"), builderA),
      compileImage(propQueryPage("pq2"), builderA),
    ]);
    const pq1 = await releaseOf("pq1", first!, cssFor("1, 2, 3"));
    const pq2 = await releaseOf("pq2", second!, cssFor("1, 2, 3"), {
      image: first!,
      release: pq1,
      slots: [TITLE],
    });
    return [pq1, pq2] as const;
  })());
}

describe("stable installed library documents (real Chrome, compiler, shell and gateway; stand-in host)", () => {
  test("Router without generated Helm loads no catalog or Helm module and uses the fixed Router singleton", async () => {
    const { partitionA, router } = await stableLibraries();
    const project = await openProject([router]);
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        await tab.goto(project.service.browserUrl);
        await settled(tab, "router-only");
        const excluded = new Set(
          libraryPartitionLink(partitionA, ["karst/catalog", "karst/helm"])
            .closure.map((module) => module.url)
            .filter((url) => partitionA.modules.has(url)),
        );
        expect(partitionA.roots.map((root) => root.specifier)).toEqual(
          expect.arrayContaining(["karst/catalog", "karst/helm"]),
        );
        expect(excluded.size).toBeGreaterThan(0);
        expect(seen.filter((request) => excluded.has(new URL(request.url).pathname))).toEqual([]);
        expect(
          await tab.evaluate(`(async () => {
          const router = await import(${JSON.stringify(partitionA.router!.url)});
          const library = await import(${JSON.stringify(partitionA.library.url)});
          // Refusing a different function proves the link already installed the callback.
          let differentRouterRefused = false;
          try { library._$installRouterRevalidate(() => undefined); }
          catch (error) { differentRouterRefused = error.code === "KST_QUERY_CAPABILITY_INVALID" &&
            error.params.reason === "different-router-instance"; }
          library._$installRouterRevalidate(router.revalidate);
          return { differentRouterRefused, sameQuery: router.query === globalThis.__stableRouterQuery };
        })()`),
        ).toEqual({ differentRouterRefused: true, sameQuery: true });
        await tab.locator("#go").click();
        await settled(tab, "about");
        await tab.locator("#back").click();
        await settled(tab, "router-only");
        expect(seen.filter((request) => request.navigation)).toHaveLength(1);
        expect(
          seen.filter((request) => new URL(request.url).pathname === partitionA.router!.url),
        ).toHaveLength(1);
        expect(seen.filter((request) => excluded.has(new URL(request.url).pathname))).toEqual([]);
        expect(errors).toEqual([]);
      });
    } finally {
      await project.close();
    }
  }, 600_000);

  test("a query read the capture never sees takes its hydrated value with no fetch, and shows the successor's answer after a release", async () => {
    const [pq1, pq2] = await propQueryReleases();
    const project = await openProject([pq1, pq2]);
    try {
      await project.promote(0);
      await withPage(async (tab, _seen, errors) => {
        await tab.goto(project.service.browserUrl);
        await settled(tab, "pq1");
        await expect.poll(() => text(tab, "plain")).toBe("loaded x");
        expect(project.forwards.filter((call) => call.method === "GET")).toEqual([]);
        // The release leaves `Plain` running; its server side is unknown, so the switch reads.
        project.setQueryValue("loaded y");
        await project.promote(1);
        await settled(tab, "pq2");
        await expect.poll(() => text(tab, "plain"), { timeout: 15_000 }).toBe("loaded y");
        expect(project.forwards.filter((call) => call.method === "GET")).toHaveLength(1);
        expect(errors).toEqual([]);
      });
    } finally {
      await project.close();
    }
  }, 600_000);

  // Router keeps the payload entry until a read takes it, at any age, with no fetch. A switch that
  // read the server side again makes it an answer from before the switch: the read that takes it
  // reads its key once. Before any switch it stands.
  test.each([
    ["after a release", true, "loaded y", 1],
    ["with no switch", false, "loaded x", 0],
  ] as const)(
    "a payload entry no hydrating read took, read later %s, shows the current answer",
    async (_name, released, shows, gets) => {
      const [wq1, wq2] = await warmQueryReleases();
      const project = await openProject([wq1, wq2]);
      try {
        await project.promote(0);
        await withPage(async (tab, _seen, errors) => {
          await tab.goto(project.service.browserUrl);
          await settled(tab, "wq1");
          await expect
            .poll(() =>
              tab.evaluate(() =>
                Object.keys((globalThis as { _$HY?: { r?: object } })._$HY?.r ?? {}),
              ),
            )
            .toContain('plain["x"]');
          project.setQueryValue("loaded y");
          if (released) {
            // The fixture's server side is unknown, so the release's switch reads.
            await project.promote(1);
            await settled(tab, "wq2");
          }
          await tab.locator("#open").click();
          await expect.poll(() => text(tab, "plain"), { timeout: 15_000 }).toBe(shows);
          await new Promise((resolve) => setTimeout(resolve, 500));
          expect(await text(tab, "plain")).toBe(shows);
          expect(project.forwards.filter((call) => call.method === "GET")).toHaveLength(gets);
          expect(errors).toEqual([]);
        });
      } finally {
        await project.close();
      }
    },
    600_000,
  );

  test("removal and re-addition keep state in partition A; partition B selects one exact reload", async () => {
    const { partitionA, partitionB, imported, removed, readded, replacement, after } =
      await stableLibraries();
    expect(partitionA.identity).not.toBe(partitionB.identity);
    const project = await openProject([imported, removed, readded, replacement, after]);
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        await tab.goto(project.service.browserUrl);
        await settled(tab, "imported");
        await tab.locator("#draft").fill("kept");
        await tab.locator("#inc").click();
        await tab.waitForFunction(() => document.getElementById("shared")?.textContent === "1");
        const original = await tab.evaluate(() => performance.timeOrigin);
        for (const [index, label] of [
          [1, "removed"],
          [2, "readded"],
        ] as const) {
          await project.promote(index);
          await settled(tab, label);
          expect(await tab.evaluate(() => performance.timeOrigin)).toBe(original);
          expect(await tab.locator("#draft").inputValue(), `${label}: draft`).toBe("kept");
          expect(await text(tab, "shared"), `${label}: counter`).toBe("1");
        }
        expect(
          await tab.evaluate(
            () => (globalThis as { __stableCatalogPartition?: string }).__stableCatalogPartition,
          ),
        ).toBe("A");
        const bModules = successorModules(replacement, readded);
        expect(bModules.size).toBeGreaterThan(0);
        let replacementCommitted = false;
        let bBeforeReload = false;
        tab.on("framenavigated", (frame) => {
          if (frame === tab.mainFrame()) replacementCommitted = true;
        });
        tab.on("request", (request) => {
          if (bModules.has(new URL(request.url()).pathname) && !replacementCommitted)
            bBeforeReload = true;
        });
        await project.promote(3);
        await settled(tab, "replacement");
        expect(bBeforeReload).toBe(false);
        expect(await tab.evaluate(() => performance.timeOrigin)).not.toBe(original);
        expect(
          await tab.evaluate(
            () => (globalThis as { __stableCatalogPartition?: string }).__stableCatalogPartition,
          ),
        ).toBe("B");
        // The native exact-reload capsule carries identity, not Solid signal values.
        expect(await tab.locator("#draft").inputValue()).toBe("draft");
        expect(await text(tab, "shared")).toBe("0");
        expect(project.opens.map((open) => [open.versionId, open.reserved])).toEqual([
          [imported.versionId, false],
          [replacement.versionId, true],
        ]);
        await tab.locator("#draft").fill("partition B");
        await tab.locator("#inc").click();
        await tab.waitForFunction(() => document.getElementById("shared")?.textContent === "1");
        await project.promote(4);
        await settled(tab, "after");
        expect(seen.filter((request) => request.navigation)).toHaveLength(2);
        expect(await tab.locator("#draft").inputValue()).toBe("partition B");
        expect(await text(tab, "shared")).toBe("1");
        expect(
          await tab.evaluate((key) => sessionStorage.getItem(key), PROJECT_EXACT_RELOAD_KEY),
        ).toBeNull();
        expect(errors).toEqual([]);
      });
    } finally {
      await project.close();
    }
  }, 600_000);

  test("failed preparation keeps its claimed partition and reloads before importing partition B", async () => {
    const { imported, replacement } = await stableLibraries();
    const project = await openProject([imported, replacement]);
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        const cold = JSON.parse(
          (imported.publication.material.files as readonly ProjectPublishedFile[]).find(
            (file) => file.role === "client-manifest",
          )!.content,
        ).cold.url as string;
        let failed = false;
        await tab.route(`**${cold}`, async (route) => {
          failed = true;
          await route.abort("failed");
        });
        await tab.goto(project.service.browserUrl);
        await expect.poll(() => failed).toBe(true);
        await expect.poll(() => project.gateway.diagnostics.length).toBeGreaterThan(0);
        const before = await tab.evaluate(() => performance.timeOrigin);
        const bModules = successorModules(replacement, imported);
        expect(bModules.size).toBeGreaterThan(0);
        let replacementCommitted = false;
        let bBeforeReload = false;
        tab.on("framenavigated", (frame) => {
          if (frame === tab.mainFrame()) replacementCommitted = true;
        });
        tab.on("request", (request) => {
          if (bModules.has(new URL(request.url()).pathname) && !replacementCommitted)
            bBeforeReload = true;
        });
        await project.promote(1);
        await settled(tab, "replacement");
        expect(bBeforeReload).toBe(false);
        expect(project.gateway.diagnostics).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              code: "KST_CLIENT_REVISION_ADMISSION_REFUSED",
              params: expect.objectContaining({
                reason: "patch-preparation",
                detail: expect.stringContaining(
                  "KST_CLIENT_REVISION_DELIVERY_REFUSED: client revision requires a fresh document",
                ),
              }),
            }),
          ]),
        );
        expect(await tab.evaluate(() => performance.timeOrigin)).not.toBe(before);
        expect(seen.filter((request) => request.navigation)).toHaveLength(2);
        expect(project.opens.map((open) => open.versionId)).toEqual([
          imported.versionId,
          replacement.versionId,
        ]);
        expect(
          await tab.evaluate(
            () => (globalThis as { __stableCatalogPartition?: string }).__stableCatalogPartition,
          ),
        ).toBe("B");
        expect(errors).toEqual([]);
      });
    } finally {
      await project.close();
    }
  }, 600_000);
});

describe("browser hydration and lifecycle (real shell + gateway, test-local host)", () => {
  test("hydrates the server root once, hands the attempt to the feed, and installs a live successor in place", async () => {
    const project = await openProject([v1, v2]);
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        const response = await tab.goto(project.service.browserUrl);
        expect(response?.status()).toBe(200);
        await settled(tab, "v1");
        const hydrated = await state(tab);
        expect(hydrated).toMatchObject({
          draftKept: true,
          hosts: 1,
          ssrRoots: 1,
          ssrLinks: 0,
          adoptedSheets: 1,
          labelColor: "rgb(1, 2, 3)",
          mounts: 1,
          theme: "dark",
          notice: null,
          counts: { label: 1, draft: 1, echo: 1, theme: 1, inc: 1, shared: 1, probe: 1 },
        });
        // Every attempt-scoped exchange echoed the attempt; the feed did not and resumed after A.
        const attemptId = project.opens[0]!.attemptId;
        expect(attemptOf(seen, "/assets/client-revision.json")).toEqual([attemptId]);
        expect(attemptOf(seen, "/__karst/project/client-state")).toEqual([attemptId]);
        // The feed request can reach `seen` after the page settles; wait for it before reading it.
        const feedRequests = () =>
          seen.filter((request) => new URL(request.url).pathname === "/__karst/project/events");
        await expect.poll(() => feedRequests().length).toBeGreaterThan(0);
        const events = feedRequests();
        expect(events[0]!.headers["last-event-id"]).toBe(`pbe1.${EPOCH}.0`);
        expect(events.every((request) => request.headers[ATTEMPT_HEADER] === undefined)).toBe(true);
        await expect.poll(() => project.settles).toEqual([{ attemptId, outcome: "transferred" }]);
        // An ordinary CSR root after hydration: typing, callbacks and provider context work.
        await tab.locator("#draft").fill("kept");
        await tab.waitForFunction(() => document.getElementById("echo")?.textContent === "kept");
        await tab.locator("#inc").click();
        await tab.waitForFunction(() => document.getElementById("shared")?.textContent === "1");
        // A live successor installs through the existing patch path with certified state kept.
        await project.promote(1);
        await settled(tab, "v2");
        const successor = await state(tab);
        // (The patch re-runs `App`'s children as a cold CSR patch does; only hydration is counted.)
        expect(successor).toMatchObject({
          draftKept: true,
          hosts: 1,
          adoptedSheets: 1,
          labelColor: "rgb(4, 5, 6)",
        });
        expect(await tab.locator("#draft").inputValue()).toBe("kept");
        expect(await tab.evaluate(() => document.getElementById("shared")?.textContent)).toBe("1");
        // After the transfer, successor exchanges no longer echo the attempt.
        expect(attemptOf(seen, "/__karst/project/client-state")).toEqual([attemptId, null]);
        expect(seen.filter((request) => request.navigation)).toHaveLength(1);
        expect(errors).toEqual([]);
      });
    } finally {
      await project.close();
    }
  }, 240_000);

  test("loads the shell's DM Sans face, also under an injected copy of the sandbox CSP", async () => {
    const project = await openProject([v1]);
    try {
      await project.promote(0);
      const origin = new URL(project.service.browserUrl).origin;
      const sandbox = headerTable({ app: origin, sandbox: origin, preview: origin }).sandbox;
      const csp = sandbox["content-security-policy"]!;
      expect(csp).toContain("font-src 'self'");
      // A conservative check: no project page is served under this CSP (in karstbox the
      // preview service worker serves project pages with none); the face would still load under
      // the karstbox page's own `default-src 'none'` policy. The last policy refuses fonts: the
      // page reports the violation, so the injected CSP is in force.
      for (const [policy, refused] of [
        [undefined, false],
        [csp, false],
        [csp.replace("font-src 'self'", "font-src 'none'"), true],
      ] as const) {
        await withPage(async (tab, seen) => {
          if (policy !== undefined) {
            await tab.route(project.service.browserUrl, async (route) => {
              const response = await route.fetch();
              await route.fulfill({
                response,
                headers: { ...response.headers(), "content-security-policy": policy },
              });
            });
          }
          await tab.addInitScript(() => {
            const scope = globalThis as unknown as { __violations: string[] };
            scope.__violations = [];
            document.addEventListener("securitypolicyviolation", (event) =>
              scope.__violations.push(event.effectiveDirective),
            );
          });
          await tab.goto(project.service.browserUrl);
          // `check` alone is true when no face matches; the loaded face must be the shell's.
          const faces = await tab.evaluate(async () => {
            await document.fonts.load('16px "DM Sans Variable"', "Karst").catch(() => undefined);
            return {
              // The latin face: the one "Karst" needs.
              faces: [...document.fonts]
                .filter((face) => face.status !== "unloaded")
                .map((face) => [face.family, face.status]),
              check: document.fonts.check('16px "DM Sans Variable"', "Karst"),
              // Font refusals only: the injected CSP also refuses this page's inline Solid
              // hydration scripts, which the font does not depend on.
              violations: (globalThis as unknown as { __violations: string[] }).__violations.filter(
                (directive) => directive === "font-src",
              ),
            };
          });
          if (refused) {
            // Both faces fail (the preload asked for one), each refusal reported.
            expect(new Set(faces.faces.map(([family, status]) => `${family} ${status}`))).toEqual(
              new Set(["DM Sans Variable error"]),
            );
            expect(faces.check).toBe(false);
            expect(faces.violations.length).toBeGreaterThan(0);
          } else {
            expect(faces).toEqual({
              faces: [["DM Sans Variable", "loaded"]],
              check: true,
              violations: [],
            });
            expect(
              seen.filter((request) =>
                new URL(request.url).pathname.startsWith("/__karst/project/shell/font/"),
              ).length,
            ).toBeGreaterThan(0);
          }
        });
      }
    } finally {
      await project.close();
    }
  }, 120_000);

  /** Holds A's first revision fetch until `promote` has run, then lets it through. */
  async function holdFirstRevision(
    tab: Page,
    url: string,
    promote: () => Promise<void>,
  ): Promise<void> {
    let reached!: () => void;
    const assetReached = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let releaseAsset!: () => void;
    const assetHeld = new Promise<void>((resolve) => {
      releaseAsset = resolve;
    });
    await tab.route("**/assets/client-revision.json", async (route) => {
      reached();
      await assetHeld;
      await route.continue();
    });
    await tab.goto(url);
    await assetReached;
    await promote();
    releaseAsset();
  }

  test("B promotes before A's first asset fetch: A completes under its lifetime, then B installs in place", async () => {
    const project = await openProject([v1, v2]);
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        await holdFirstRevision(tab, project.service.browserUrl, () => project.promote(1));
        await settled(tab, "v2");
        const attemptId = project.opens[0]!.attemptId;
        // A's revision was served for the attempt although B was active; A installed and
        // transferred before catch-up, which then patched B onto the hydrated root.
        const revision = seen.find(
          (request) => new URL(request.url).pathname === "/assets/client-revision.json",
        )!;
        expect(revision.headers[ATTEMPT_HEADER]).toBe(attemptId);
        expect(revision.headers["x-karst-project-version"]).toBe(v1.versionId);
        await expect.poll(() => project.settles).toEqual([{ attemptId, outcome: "transferred" }]);
        expect(project.opens).toHaveLength(1);
        expect(await state(tab)).toMatchObject({
          draftKept: true,
          hosts: 1,
          adoptedSheets: 1,
          labelColor: "rgb(4, 5, 6)",
        });
        expect(seen.filter((request) => request.navigation)).toHaveLength(1);
        expect(errors).toEqual([]);
      });
    } finally {
      await project.close();
    }
  }, 240_000);

  test("B and C promote before A's first asset fetch: A completes, then the missed B makes C inapplicable and the page reloads to C", async () => {
    const project = await openProject([v1, v2, v3]);
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        await holdFirstRevision(tab, project.service.browserUrl, async () => {
          await project.promote(1);
          await project.promote(2);
        });
        await settled(tab, "v3");
        const [first, second] = project.opens;
        // A completed and transferred under its attempt. B is no longer servable, so C (whose
        // predecessor is B) cannot follow A in place or by exact reload: the document reloads
        // without a record and the gateway serves C, which hydrates.
        expect(project.opens.map((open) => [open.versionId, open.reserved])).toEqual([
          [v1.versionId, false],
          [v3.versionId, false],
        ]);
        // S3B: C's hydrated root is interactive before its bootstrap is confirmed, so its transfer
        // may land just after the page reads as settled.
        await expect
          .poll(() => project.settles)
          .toEqual([
            { attemptId: first!.attemptId, outcome: "transferred" },
            { attemptId: second!.attemptId, outcome: "transferred" },
          ]);
        expect(seen.filter((request) => request.navigation)).toHaveLength(2);
        // A's inapplicable-successor report settles before the reload replaces its document.
        expect(
          project.gateway.diagnostics.filter(
            (diagnostic) =>
              diagnostic.code === "KST_CLIENT_REVISION_DELIVERY_REFUSED" &&
              diagnostic.params.kind === "inapplicable",
          ),
        ).toHaveLength(1);
        expect(
          await tab.evaluate((key) => sessionStorage.getItem(key), PROJECT_EXACT_RELOAD_KEY),
        ).toBeNull();
        expect(await state(tab)).toMatchObject({
          draftKept: true,
          hosts: 1,
          ssrLinks: 0,
          adoptedSheets: 1,
          labelColor: "rgb(7, 8, 9)",
          mounts: 1,
        });
        expect(errors).toEqual([]);
      });
    } finally {
      await project.close();
    }
  }, 240_000);

  // The hydrated sibling's memo is replayed under Solid's `subFetch` Promise swap; its managed read
  // must not leave it pending for good, or the fresh render's transaction never commits.
  test("a failed fragment beside a hydrated live-query section: its fresh live read commits, runs its effect and confirms once", async () => {
    const project = await openProject([fq1]);
    try {
      await project.promote(0);
      await withPage(async (tab, _seen, errors) => {
        await tab.goto(project.service.browserUrl);
        await settled(tab, "fq1");
        await tab.waitForFunction(
          () =>
            document.getElementById("flaky")?.textContent === "fresh" &&
            document.getElementById("flaky-read")?.textContent === "loaded x",
          undefined,
          { timeout: 30_000 },
        );
        const recovery = () => eventsOf(project.activity, "ui-bootstrap-recovery");
        await expect.poll(recovery).toHaveLength(1);
        expect(recovery()[0]).toMatchObject({
          attemptId: project.opens[0]!.attemptId,
          outcome: "recovered",
        });
        expect(
          await tab.evaluate(() => (globalThis as { __flakyEffects?: number }).__flakyEffects),
        ).toBe(1);
        expect(await text(tab, "steady")).toBe("loaded x");
        expect(errors.every((message) => message === "Internal Server Error")).toBe(true);
      });
    } finally {
      await project.close();
    }
  }, 240_000);

  test("B promotes while A's recovery report is held: the report records once under A's attempt", async () => {
    const project = await openProject([f1, f2]);
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        let reached!: () => void;
        const reportReached = new Promise<void>((resolve) => {
          reached = resolve;
        });
        let releaseReport!: () => void;
        const reportHeld = new Promise<void>((resolve) => {
          releaseReport = resolve;
        });
        await tab.route("**/__karst/project/bootstrap-recovery", async (route) => {
          reached();
          await reportHeld;
          await route.continue();
        });
        await tab.goto(project.service.browserUrl);
        await reportReached;
        const attemptId = project.opens[0]!.attemptId;
        const recovery = () => eventsOf(project.activity, "ui-bootstrap-recovery");
        expect(recovery()).toEqual([]);
        await project.promote(1);
        releaseReport();
        await settled(tab, "f2");
        await expect.poll(recovery).toHaveLength(1);
        // Correlated by the issued attempt, not by the active release B.
        expect(recovery()[0]).toMatchObject({ attemptId, outcome: "recovered" });
        // The original failure is its own observation, recorded with the document and never retracted.
        const failed = eventsOf(project.activity, "ui-bootstrap-fragment-failed");
        expect(failed).toEqual([
          expect.objectContaining({
            attemptId,
            fragmentId: recovery()[0]!.fragmentId,
            boundary: recovery()[0]!.boundary,
          }),
        ]);
        expect(project.activity.indexOf(failed[0]!)).toBeLessThan(
          project.activity.indexOf(recovery()[0]!),
        );
        const reports = seen.filter(
          (request) => new URL(request.url).pathname === "/__karst/project/bootstrap-recovery",
        );
        expect(reports.map((request) => request.headers[ATTEMPT_HEADER])).toEqual([attemptId]);
        expect(project.opens).toHaveLength(1);
        await expect.poll(() => project.settles).toEqual([{ attemptId, outcome: "transferred" }]);
        expect(await tab.evaluate(() => document.getElementById("flaky")?.textContent)).toBe(
          "fresh",
        );
        expect(await state(tab)).toMatchObject({ hosts: 1, labelColor: "rgb(22, 23, 24)" });
        expect(seen.filter((request) => request.navigation)).toHaveLength(1);
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(recovery()).toHaveLength(1);
        expect(errors.every((message) => message === "Internal Server Error")).toBe(true);
      });
    } finally {
      await project.close();
    }
  }, 240_000);

  test("a hydration mismatch reports KST_HYDRATION_FAILED and renders A fresh under the same attempt", async () => {
    // The grant omits the derived regions the server rendered: the browser does not mirror them.
    const project = await openProject([v1], {
      grantHydration: (release) => ({ ...release.hydration, derivedRegions: [] }),
    });
    try {
      expect(v1.hydration.derivedRegions.length).toBeGreaterThan(0);
      await project.promote(0);
      await withPage(async (tab, _seen, errors) => {
        await tab.goto(project.service.browserUrl);
        await settled(tab, "v1");
        const fresh = await state(tab);
        expect(fresh).toMatchObject({
          draftKept: false,
          hosts: 1,
          ssrRoots: 0,
          ssrLinks: 0,
          adoptedSheets: 1,
          labelColor: "rgb(1, 2, 3)",
          counts: { label: 1, draft: 1, echo: 1 },
        });
        expect(fresh.notice).toContain("KST_HYDRATION_FAILED");
        await expect
          .poll(() => project.gateway.diagnostics.map((diagnostic) => diagnostic.code))
          .toContain("KST_HYDRATION_FAILED");
        await expect
          .poll(() => project.settles)
          .toEqual([{ attemptId: project.opens[0]!.attemptId, outcome: "transferred" }]);
        await tab.locator("#draft").fill("fresh");
        await tab.waitForFunction(() => document.getElementById("echo")?.textContent === "fresh");
        expect(errors).toEqual([]);
      });
    } finally {
      await project.close();
    }
  }, 240_000);

  test("an exchange after retention expiry refuses coded and the page reloads the current release", async () => {
    const clock = controlledClock();
    const project = await openProject([v1, v2], { clock });
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        let reached!: () => void;
        const assetReached = new Promise<void>((resolve) => {
          reached = resolve;
        });
        let releaseAsset!: () => void;
        const assetHeld = new Promise<void>((resolve) => {
          releaseAsset = resolve;
        });
        let held = false;
        let refused: { status: number; body: string } | undefined;
        await tab.route("**/assets/client-revision.json", async (route) => {
          if (held) return route.continue();
          held = true;
          reached();
          await assetHeld;
          const response = await route.fetch();
          refused = { status: response.status(), body: await response.text() };
          await route.fulfill({ response });
        });
        await tab.goto(project.service.browserUrl);
        await assetReached;
        await project.promote(1);
        clock.advance(60_000);
        releaseAsset();
        await settled(tab, "v2");
        // A's late exchange refused with the retention-expiry code instead of resolving against B.
        expect(refused?.status).toBe(410);
        expect(JSON.parse(refused!.body)).toMatchObject({
          kind: "bootstrap-refused",
          diagnostic: { code: "KST_BOOTSTRAP_RETENTION_EXPIRED" },
        });
        expect(seen.filter((request) => request.navigation)).toHaveLength(2);
        expect(project.opens.map((open) => open.versionId)).toEqual([v1.versionId, v2.versionId]);
        expect(project.settles[0]).toEqual({
          attemptId: project.opens[0]!.attemptId,
          outcome: "released",
        });
        expect(await state(tab)).toMatchObject({
          draftKept: true,
          hosts: 1,
          labelColor: "rgb(4, 5, 6)",
        });
        expect(errors).toEqual([]);
      });
    } finally {
      await project.close();
    }
  }, 240_000);

  test("the failure document runs no release code and reloads into a hydrated page on the next promotion", async () => {
    const project = await openProject([v1, v2], {
      answer: (call) =>
        call === 0
          ? {
              kind: "unavailable",
              diagnostic: {
                code: "KST_SSR_BOOTSTRAP_UNAVAILABLE",
                fault: "system",
                repairId: "report-system-fault",
                params: { reason: "renderer-fault" },
              },
            }
          : undefined,
    });
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        const failure = await tab.goto(project.service.browserUrl);
        expect(failure?.status()).toBe(500);
        await tab.waitForFunction(
          () =>
            document
              .querySelector("[data-bootstrap-failure]")
              ?.textContent?.includes("KST_SSR_BOOTSTRAP_UNAVAILABLE") === true,
        );
        expect(seen.some((request) => new URL(request.url).pathname.startsWith("/m/"))).toBe(false);
        await project.promote(1);
        await settled(tab, "v2");
        expect(await state(tab)).toMatchObject({
          draftKept: true,
          hosts: 1,
          labelColor: "rgb(4, 5, 6)",
        });
        expect(errors).toEqual([]);
      });
    } finally {
      await project.close();
    }
  }, 240_000);

  test("hydrated queries attach once under the attempt without an initial refetch; a later refresh refetches", async () => {
    const project = await openProject([q1]);
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        await tab.goto(project.service.browserUrl);
        await settled(tab, "q1");
        // The label can settle before the hydrated query's attachment answers.
        await expect.poll(() => text(tab, "summary")).toBe("loaded x");
        const attemptId = project.opens[0]!.attemptId;
        await expect
          .poll(() => project.forwards.filter((call) => call.path === "/_server/query-refresh"))
          .toHaveLength(1);
        expect(project.forwards).toEqual([
          {
            method: "POST",
            path: "/_server/query-refresh",
            attempt: attemptId,
            body: JSON.stringify({ bindings: ["binding-ssr"] }),
          },
        ]);
        expect(project.queryCalls).toHaveLength(1);
        // The host saw the attachment under the attempt before the attempt transferred. The settle
        // can land after the attach forward answers, so poll for the whole log.
        await expect.poll(() => project.log).toEqual([`attach:${attemptId}`, "settle:transferred"]);
        await expect.poll(() => project.settles).toEqual([{ attemptId, outcome: "transferred" }]);
        // Refresh after hydration is the ordinary managed path.
        project.setQueryValue("loaded y");
        project.refreshStreams[0]!.refresh();
        await tab.waitForFunction(
          () => document.getElementById("summary")?.textContent === "loaded y",
          undefined,
          { timeout: 15_000 },
        );
        expect(project.forwards.filter((call) => call.method === "GET")).toHaveLength(1);
        expect(errors).toEqual([]);
      });
    } finally {
      await project.close();
    }
  }, 240_000);

  test("after a hydration mismatch the fresh root shows a change committed after the SSR read, attaches a new binding and a later refresh reaches it", async () => {
    // Browser reads answer as the real host does: a paired envelope at a later head each time.
    let value = "loaded x";
    let reads = 0;
    const project = await openProject([q1], {
      html: (html) => {
        // Committed after the SSR read (head 7), before the browser reads anything.
        value = "loaded z";
        // A server node no browser render claims: hydration settles KST_HYDRATION_FAILED after the query hydrated.
        return `${html}<b _hk="tunclaimed"></b>`;
      },
      data: (request, url) => {
        if (request.method !== "GET") return undefined;
        reads += 1;
        const answer = queryEnvelope({
          queryKey: request.headers.get("x-karst-query-key")!,
          serverReferenceId: decodeURIComponent(url.pathname.slice("/_server/data/".length)),
          args: ["x"],
          value,
          binding: `binding-read-${String(reads)}`,
          position: String(7 + reads),
        });
        return Promise.resolve(
          new Response(new TextDecoder().decode(answer.body), {
            headers: answer.headers.map(([name, header]): [string, string] => [name, header]),
          }),
        );
      },
    });
    try {
      await project.promote(0);
      await withPage(async (tab, _seen, errors) => {
        await tab.goto(project.service.browserUrl);
        await settled(tab, "q1");
        const fresh = await state(tab);
        expect(fresh).toMatchObject({ hosts: 1, ssrRoots: 0 });
        expect(fresh.notice).toContain("KST_HYDRATION_FAILED");
        // The discarded root's session released the SSR binding. The fresh root's read is a Router
        // cache hit showing the SSR value (head 7); the coordinator's binding GET answers at head 8,
        // so the Router refetches once and the page shows the committed change.
        await tab.waitForFunction(
          () => document.getElementById("summary")?.textContent === "loaded z",
          undefined,
          { timeout: 15_000 },
        );
        await expect.poll(() => reads).toBe(2);
        await expect
          .poll(() =>
            project.forwards
              .filter((call) => call.path === "/_server/query-refresh")
              .flatMap((call) => (JSON.parse(call.body) as { bindings: string[] }).bindings),
          )
          .toContain("binding-read-2");
        // A refresh the host publishes reaches the fresh root.
        value = "loaded y";
        for (const stream of project.refreshStreams) {
          try {
            stream.refresh();
          } catch {
            /* a stream the browser closed */
          }
        }
        await tab.waitForFunction(
          () => document.getElementById("summary")?.textContent === "loaded y",
          undefined,
          { timeout: 15_000 },
        );
        expect(errors).toEqual([]);
      });
    } finally {
      await project.close();
    }
  }, 240_000);

  test("a document whose authored markup swallows the terminal witness is incomplete: the hydrated root stays live and the failure is reported once", async () => {
    // An unterminated `<textarea>` in the SSR root swallows everything after it: the shell-end
    // marker and the terminal witness (`witness-missing`). The query's value is in the
    // shell's own data script, so the section hydrated before the textarea.
    const project = await openProject([q1, q2], { html: (html) => `${html}<textarea>` });
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        await tab.goto(project.service.browserUrl);
        await settled(tab, "q1");
        const held = await state(tab);
        // The root hydrated once parsing ended and stays; nothing rendered client-side.
        expect(held).toMatchObject({ hosts: 1, ssrRoots: 1 });
        expect(held.notice).toContain("KST_SSR_DOCUMENT_NOT_ACCEPTED");
        // The hydrated query kept its server value and attached under the attempt while hydrating
        // (before the terminal was read); nothing was read from the browser. The value renders
        // when the attachment answers, which may follow the settled label.
        await tab.waitForFunction(
          () => document.getElementById("summary")?.textContent === "loaded x",
          undefined,
          { timeout: 15_000 },
        );
        const attemptId = project.opens[0]!.attemptId;
        await expect
          .poll(() => project.forwards)
          .toEqual([
            {
              method: "POST",
              path: "/_server/query-refresh",
              attempt: attemptId,
              body: JSON.stringify({ bindings: ["binding-ssr"] }),
            },
          ]);
        // The coded report reached the gateway once, under the attempt.
        await expect
          .poll(() => project.gateway.diagnostics.map((diagnostic) => diagnostic.code))
          .toEqual(["KST_SSR_DOCUMENT_NOT_ACCEPTED"]);
        expect(project.gateway.diagnostics[0]!.params).toMatchObject({ reason: "witness-missing" });
        // Playwright reports a request over CDP, which can trail the gateway that served it.
        await expect
          .poll(() => attemptOf(seen, "/__karst/project/diagnostics"))
          .toEqual([attemptId]);
        expect(attemptOf(seen, "/__karst/project/client-state")).toEqual([]);
        // The page follows the feed and reloads into the next promotion.
        await project.promote(1);
        await tab.waitForFunction(
          () => document.getElementById("label")?.textContent === "q2",
          undefined,
          { timeout: 30_000 },
        );
        expect(seen.filter((request) => request.navigation)).toHaveLength(2);
        expect(errors).toEqual([]);
      });
    } finally {
      await project.close();
    }
  }, 240_000);

  test("B promotes while A's query attachment is held: the attach transfers A's binding, then B installs", async () => {
    const project = await openProject([q1, q2]);
    try {
      await project.promote(0);
      await withPage(async (tab, _seen, errors) => {
        let reached!: () => void;
        const attachReached = new Promise<void>((resolve) => {
          reached = resolve;
        });
        let releaseAttach!: () => void;
        const attachHeld = new Promise<void>((resolve) => {
          releaseAttach = resolve;
        });
        let held = false;
        // The attach is a virtual stream: its open waits here before its control POST is sent.
        await tab.exposeFunction("__holdQueryRefreshOpen", async (path: string) => {
          if (path === "/_server/query-refresh" && !held) {
            held = true;
            reached();
            await attachHeld;
          }
        });
        await addStreamMuxObserver(tab, "__holdQueryRefreshOpen");
        await tab.goto(project.service.browserUrl);
        await attachReached;
        // The attempt cannot transfer before its attachment is answered.
        expect(project.settles).toEqual([]);
        await project.promote(1);
        releaseAttach();
        await settled(tab, "q2");
        const attemptId = project.opens[0]!.attemptId;
        const attaches = project.forwards.filter((call) => call.path === "/_server/query-refresh");
        expect(attaches[0]).toEqual({
          method: "POST",
          path: "/_server/query-refresh",
          attempt: attemptId,
          body: JSON.stringify({ bindings: ["binding-ssr"] }),
        });
        expect(project.log.slice(0, 2)).toEqual([`attach:${attemptId}`, "settle:transferred"]);
        await expect.poll(() => project.settles).toEqual([{ attemptId, outcome: "transferred" }]);
        // One host read (A's render) and no browser refetch; B kept A's hydrated value.
        expect(project.queryCalls).toHaveLength(1);
        expect(project.forwards.filter((call) => call.method === "GET")).toEqual([]);
        expect(project.opens).toHaveLength(1);
        expect(await tab.evaluate(() => document.getElementById("summary")?.textContent)).toBe(
          "loaded x",
        );
        expect(await state(tab)).toMatchObject({ hosts: 1, labelColor: "rgb(13, 14, 15)" });
        expect(errors).toEqual([]);
      });
    } finally {
      await project.close();
    }
  }, 240_000);

  test("a hydrated query read inside createMemo is reused, not refetched", async () => {
    const project = await openProject([qm]);
    try {
      await project.promote(0);
      await withPage(async (tab, _seen, errors) => {
        await tab.goto(project.service.browserUrl);
        await settled(tab, "qm");
        expect(await tab.evaluate(() => document.getElementById("summary")?.textContent)).toBe(
          "loaded x",
        );
        // The hydrated entry attached its live binding; had the replay dropped it, the router would
        // have refetched the query from the browser.
        await expect
          .poll(() => project.forwards.filter((call) => call.path === "/_server/query-refresh"))
          .toHaveLength(1);
        expect(project.forwards.filter((call) => call.method === "GET")).toEqual([]);
        expect(project.queryCalls).toHaveLength(1);
        expect(errors).toEqual([]);
      });
    } finally {
      await project.close();
    }
  }, 240_000);

  test("A→B exact reload with C promoted before the document: B hydrates and consumes B's capsule, then C installs", async () => {
    const project = await openProject([v1, q1, q2]);
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        const writes = new Map<string, string>();
        await tab.exposeFunction("__t7StorageWrite", (key: string, value: string) => {
          writes.set(key, value);
        });
        await tab.addInitScript(() => {
          const setItem = Storage.prototype.setItem;
          Storage.prototype.setItem = function (key: string, value: string) {
            (
              globalThis as unknown as { __t7StorageWrite(key: string, value: string): void }
            ).__t7StorageWrite(key, value);
            return setItem.call(this, key, value);
          };
        });
        await tab.goto(project.service.browserUrl);
        await settled(tab, "v1");
        let reached!: () => void;
        const reloadReached = new Promise<void>((resolve) => {
          reached = resolve;
        });
        let releaseReload!: () => void;
        const reloadHeld = new Promise<void>((resolve) => {
          releaseReload = resolve;
        });
        await tab.route(`${project.service.browserUrl.replace(/\/$/u, "")}/`, async (route) => {
          if (route.request().isNavigationRequest()) {
            reached();
            await reloadHeld;
          }
          await route.continue();
        });
        await project.promote(1);
        await reloadReached;
        // The page is mid-navigation here, so the record is read from the writes it made.
        expect(writes.get(PROJECT_EXACT_RELOAD_KEY)).toEqual(expect.any(String));
        expect(writes.get(PROJECT_EXACT_RELOAD_TARGET_KEY)).toBe(q1.versionId);
        const reserve = seen.find(
          (request) => new URL(request.url).pathname === "/__karst/project/reload-target",
        );
        expect(reserve?.method).toBe("POST");
        await project.promote(2);
        releaseReload();
        await settled(tab, "q2");
        // The reload document selected B (reserved) although C was active; B consumed its capsule.
        expect(project.opens.map((open) => [open.versionId, open.reserved])).toEqual([
          [v1.versionId, false],
          [q1.versionId, true],
        ]);
        expect(
          await tab.evaluate((key) => sessionStorage.getItem(key), PROJECT_EXACT_RELOAD_KEY),
        ).toBeNull();
        expect(project.settles.map((settle) => settle.outcome)).toEqual([
          "transferred",
          "transferred",
        ]);
        expect(await tab.evaluate(() => document.getElementById("summary")?.textContent)).toBe(
          "loaded x",
        );
        expect(await state(tab)).toMatchObject({
          hosts: 1,
          ssrLinks: 0,
          adoptedSheets: 1,
          labelColor: "rgb(13, 14, 15)",
        });
        expect(errors).toEqual([]);
      });
    } finally {
      await project.close();
    }
  }, 240_000);

  /**
   * Test-local host for `optimisticPage`: POST commits the action (held until `release`) and records
   * its submission token; like the host, it answers a single-flight request with data for exactly
   * the active keys it names (this page's route names none). GET answers the committed value paired
   * with coverage for exactly the roster the browser sent. `commit` maps the query value to the
   * committed value and the action's result (default: the counter's increment).
   */
  function optimisticHost(
    initial: unknown = 1,
    commit: (value: unknown) => { value: unknown; result: unknown } = (value) => ({
      value: Number(value) + 1,
      result: Number(value) + 1,
    }),
  ) {
    let total = initial;
    let result: unknown;
    let reads = 0;
    const committed = new Set<string>();
    const coverageRosters: (readonly string[])[] = [];
    let reached!: () => void;
    const actionReached = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let release!: () => void;
    const actionHeld = new Promise<void>((resolve) => {
      release = resolve;
    });
    const read = async (call: UiRenderReadCallV1) =>
      queryEnvelope({
        queryKey: call.queryKey!,
        serverReferenceId: call.serverReferenceId,
        args: call.args,
        value: total,
        binding: "binding-ssr",
      });
    const data = async (request: Request, url: URL): Promise<Response> => {
      if (request.method === "POST") {
        const header = request.headers.get("x-karst-submission-correlation");
        const { token } = JSON.parse(Buffer.from(header!, "base64url").toString("utf8")) as {
          token: string;
        };
        reached();
        await actionHeld;
        committed.add(token);
        ({ value: total, result } = commit(total));
        const headers = {
          "content-type": "application/json",
          "x-server-function-format": "8",
          "x-karst-invocation-id": `inv:a5:${String(committed.size)}`,
        };
        const active = decodeActiveQueryKeyRequest(
          request.headers.get(ACTIVE_QUERY_KEYS_HEADER) ?? undefined,
        );
        if (!active.ok) return new Response(JSON.stringify(result), { headers });
        if (active.request.keys.length > 0)
          throw new Error("fixture collects no active query keys");
        return new Response(JSON.stringify({ value: result, data: {} }), {
          headers: { ...headers, "x-single-flight": "true" },
        });
      }
      reads += 1;
      const decoded = decodeQueryCoverageRequest(
        request.headers.get(QUERY_COVERAGE_HEADER) ?? undefined,
      );
      if (decoded.ok) coverageRosters.push(decoded.request.tokens);
      const coverage = decoded.ok
        ? {
            request: decoded.request,
            evidence: {
              revision: 1 as const,
              rosterRevision: decoded.request.rosterRevision,
              rows: decoded.request.tokens.map((token) => {
                if (!committed.has(token)) return { token, status: "uncovered" as const };
                const encoded = encodeOperationResult(result);
                if (!encoded.ok) throw new Error("fixture result cannot encode");
                return {
                  token,
                  status: "covered" as const,
                  committedFence: 1,
                  encodedResult: encoded.encoded,
                };
              }),
            },
          }
        : undefined;
      const answer = queryEnvelope({
        queryKey: request.headers.get("x-karst-query-key")!,
        serverReferenceId: decodeURIComponent(url.pathname.slice("/_server/data/".length)),
        args: [],
        value: total,
        binding: `binding-read-${String(reads)}`,
        position: String(7 + reads),
        ...(coverage === undefined ? {} : { coverage }),
      });
      return new Response(new TextDecoder().decode(answer.body), {
        headers: answer.headers.map(([name, value]): [string, string] => [name, value]),
      });
    };
    return {
      read,
      data,
      committed,
      coverageRosters,
      actionReached,
      release,
      /** A committed change from outside this page: the next read answers it. */
      setTotal(value: number) {
        total = value;
      },
    };
  }

  test("after a hydration mismatch the fresh managed view attaches a new binding and a later refresh reaches it", async () => {
    const host = optimisticHost();
    // A server node no browser render claims: hydration settles KST_HYDRATION_FAILED whatever the view renders.
    const project = await openProject([o1], {
      read: host.read,
      data: host.data,
      html: (html) => `${html}<b _hk="tunclaimed"></b>`,
    });
    try {
      await project.promote(0);
      await withPage(async (tab, _seen, errors) => {
        await tab.goto(project.service.browserUrl);
        await settled(tab, "o1");
        expect((await state(tab)).notice).toContain("KST_HYDRATION_FAILED");
        await tab.waitForFunction(() => document.getElementById("count")?.textContent === "1");
        // The fresh root's read is a Router cache hit at the SSR head (7). The coordinator's binding
        // GET answers at head 8 with the same value digest, so its binding attaches without a
        // refetch (#1344 compares digests, not heads). Refreshing before it attaches would miss it.
        await expect
          .poll(() =>
            project.forwards
              .filter((call) => call.path === "/_server/query-refresh")
              .flatMap((call) => (JSON.parse(call.body) as { bindings: string[] }).bindings),
          )
          .toContain("binding-read-1");
        expect(
          project.forwards.filter(
            (call) => call.method === "GET" && call.path.startsWith("/_server/data/"),
          ),
        ).toHaveLength(1);
        // A change committed elsewhere: the host publishes one refresh, which reaches the fresh view.
        host.setTotal(5);
        for (const stream of project.refreshStreams) {
          try {
            stream.refresh();
          } catch {
            /* a stream the browser closed */
          }
        }
        await tab.waitForFunction(
          () => document.getElementById("count")?.textContent === "5",
          undefined,
          { timeout: 15_000 },
        );
        expect(errors).toEqual([]);
      });
    } finally {
      host.release();
      await project.close();
    }
  }, 240_000);

  // The server render selects managed optimism exactly as the browser does and seeds the view from
  // its paired read; the browser pairs the hydrated read while binding, so one owner tree hydrates.
  test("after hydration an optimistic action predicts once, commits and refreshes once", async () => {
    const host = optimisticHost();
    const project = await openProject([o1], { read: host.read, data: host.data });
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        await tab.goto(project.service.browserUrl);
        await settled(tab, "o1");
        const attemptId = project.opens[0]!.attemptId;
        await expect.poll(() => project.settles).toEqual([{ attemptId, outcome: "transferred" }]);
        expect(project.gateway.diagnostics).toEqual([]);
        // The server rendered the committed value with no pending entry, from one host read.
        expect(project.rendered[0]).toMatch(/<p id="count">1<\/p><p id="pending">0<\/p>/u);
        expect(project.queryCalls).toHaveLength(1);
        // Hydration kept the server value and read nothing again; from parser insertion through
        // the transfer, SSR and bootstrap dispatched no action and showed no prediction.
        expect(await history(tab, "count")).toEqual(["1"]);
        expect(await history(tab, "pending")).toEqual(["0"]);
        expect(host.committed.size).toBe(0);
        expect(
          seen.filter((request) => new URL(request.url).pathname.startsWith("/_server/data/")),
        ).toEqual([]);
        expect(project.forwards.map((call) => `${call.method} ${call.path}`)).toEqual([
          "POST /_server/query-refresh",
        ]);
        // The action predicts at once and holds its prediction while the host has not answered.
        await tab.locator("#add").click();
        await host.actionReached;
        await tab.waitForFunction(() => document.getElementById("pending")?.textContent === "1");
        expect(await tab.evaluate(() => document.getElementById("count")?.textContent)).toBe("2");
        host.release();
        // The action commits without collected query data (awaiting-data); the one read that
        // follows covers the submission and retires the prediction.
        await tab.waitForFunction(
          () => document.getElementById("pending")?.textContent === "0",
          undefined,
          { timeout: 15_000 },
        );
        expect(host.committed.size).toBe(1);
        const hostCalls = () =>
          project.forwards.map(
            (call) =>
              `${call.method} ${call.path.startsWith("/_server/data/") ? "/_server/data" : call.path}`,
          );
        await expect
          .poll(hostCalls)
          .toEqual([
            "POST /_server/query-refresh",
            "POST /_server/data",
            "GET /_server/data",
            "POST /_server/query-refresh",
          ]);
        expect(host.coverageRosters).toEqual([[...host.committed]]);
        // One stream carries the document's bindings: the hydrated one, then the covering read's.
        expect(
          project.forwards
            .filter((call) => call.path === "/_server/query-refresh")
            .map((call) => (JSON.parse(call.body) as { bindings: string[] }).bindings),
        ).toEqual([["binding-ssr"], ["binding-read-1"]]);
        // Exactly one prediction, shown and retired without flicker.
        expect(await tab.evaluate(() => document.getElementById("count")?.textContent)).toBe("2");
        expect(await history(tab, "count")).toEqual(["1", "2"]);
        expect(await history(tab, "pending")).toEqual(["0", "1", "0"]);
        expect(project.gateway.diagnostics).toEqual([]);
        expect(errors).toEqual([]);
      });
    } finally {
      host.release();
      await project.close();
    }
  }, 240_000);

  // A keyed managed list: the server projection renders the paired read's rows, and the browser
  // hydrates the same owner tree over them.
  test("a managed optimistic list renders its rows on the server, hydrates, and removes one row", async () => {
    const host = optimisticHost(
      [
        { id: 1, title: "one" },
        { id: 2, title: "two" },
      ],
      (value) => ({ value: (value as { id: number }[]).filter((row) => row.id !== 1), result: 1 }),
    );
    const project = await openProject([ol1], { read: host.read, data: host.data });
    try {
      await project.promote(0);
      await withPage(async (tab, _seen, errors) => {
        await tab.goto(project.service.browserUrl);
        await settled(tab, "ol1");
        const attemptId = project.opens[0]!.attemptId;
        await expect.poll(() => project.settles).toEqual([{ attemptId, outcome: "transferred" }]);
        // The server rendered the paired read's rows, and hydration claimed them.
        expect(project.rendered[0]).toMatch(/<li[^>]*>one<\/li><li[^>]*>two<\/li>/u);
        expect(project.rendered[0]).toMatch(/<p id="count">2<\/p><p id="pending">0<\/p>/u);
        expect(project.gateway.diagnostics).toEqual([]);
        expect(await history(tab, "count")).toEqual(["2"]);
        const titles = () =>
          tab.evaluate(() =>
            [...document.querySelectorAll("#items li")].map((li) => li.textContent),
          );
        expect(await titles()).toEqual(["one", "two"]);
        // The prediction removes the row at once; no row maps as undefined (KST_FAULT_SITE_UNJOINABLE).
        await tab.locator("#remove").click();
        await host.actionReached;
        await tab.waitForFunction(() => document.getElementById("pending")?.textContent === "1");
        expect(await titles()).toEqual(["two"]);
        expect(project.gateway.diagnostics).toEqual([]);
        host.release();
        await tab.waitForFunction(
          () => document.getElementById("pending")?.textContent === "0",
          undefined,
          { timeout: 15_000 },
        );
        expect(host.committed.size).toBe(1);
        expect(host.coverageRosters).toEqual([[...host.committed]]);
        expect(await titles()).toEqual(["two"]);
        expect(await history(tab, "count")).toEqual(["2", "1"]);
        expect(await history(tab, "pending")).toEqual(["0", "1", "0"]);
        expect(project.gateway.diagnostics).toEqual([]);
        expect(errors).toEqual([]);
      });
    } finally {
      host.release();
      await project.close();
    }
  }, 240_000);

  test("Router link navigation after hydration stays client-side on the hydrated root", async () => {
    const project = await openProject([r1]);
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        await tab.goto(project.service.browserUrl);
        await settled(tab, "r1");
        expect(await state(tab)).toMatchObject({
          hosts: 1,
          ssrRoots: 1,
          labelColor: "rgb(28, 29, 30)",
        });
        const documents = () =>
          seen.filter(
            (request) => request.navigation || request.headers["sec-fetch-dest"] === "document",
          );
        await tab.locator("#go").click();
        await settled(tab, "about");
        expect(new URL(tab.url()).pathname).toBe("/about");
        await tab.locator("#back").click();
        await settled(tab, "r1");
        expect(new URL(tab.url()).pathname).toBe("/");
        // One document: the gateway saw no second page load and opened one attempt.
        expect(documents().map((request) => new URL(request.url).pathname)).toEqual(["/"]);
        expect(project.opens).toHaveLength(1);
        await expect
          .poll(() => project.settles)
          .toEqual([{ attemptId: project.opens[0]!.attemptId, outcome: "transferred" }]);
        expect(await state(tab)).toMatchObject({ hosts: 1, labelColor: "rgb(28, 29, 30)" });
        expect(errors).toEqual([]);
      });
    } finally {
      await project.close();
    }
  }, 240_000);

  test("a page's <Title> is the document's one title on the server render, after hydration and after Router navigation", async () => {
    const project = await openProject([t1]);
    try {
      await project.promote(0);
      await withPage(async (tab, _seen, errors) => {
        const response = await tab.goto(project.service.browserUrl);
        const served = await response!.text();
        // The server render's title rides the document head, ahead of the mount.
        expect(served.slice(0, served.indexOf("</head>"))).toContain('"Home title"');
        await settled(tab, "t1");
        const titles = () =>
          tab.evaluate(() =>
            [...document.querySelectorAll("title")].map((title) => [
              title.parentElement?.tagName,
              title.textContent,
            ]),
          );
        expect(await titles()).toEqual([["HEAD", "Home title"]]);
        await tab.locator("#go").click();
        await settled(tab, "about");
        await expect.poll(titles).toEqual([["HEAD", "About title"]]);
        expect(await tab.title()).toBe("About title");
        await tab.locator("#back").click();
        await settled(tab, "t1");
        await expect.poll(titles).toEqual([["HEAD", "Home title"]]);
        expect(project.opens).toHaveLength(1);
        expect(errors).toEqual([]);
      });
    } finally {
      await project.close();
    }
  }, 240_000);

  test("a project without a router server-renders any path and hydrates it without a mismatch", async () => {
    const project = await openProject([v1]);
    try {
      await project.promote(0);
      await withPage(async (tab, _seen, errors) => {
        // The generated root's one route is `/*`: the server renders the entry at `/x/y` as at `/`.
        const response = await tab.goto(`${project.service.browserUrl}x/y`);
        expect(await response!.text()).toContain("data-ssr-root");
        await settled(tab, "v1");
        expect(await state(tab)).toMatchObject({
          draftKept: true,
          hosts: 1,
          ssrRoots: 1,
          mounts: 1,
          notice: null,
        });
        expect(await tab.locator("[data-karst-not-found]").count()).toBe(0);
        await expect
          .poll(() => project.settles)
          .toEqual([{ attemptId: project.opens[0]!.attemptId, outcome: "transferred" }]);
        expect(errors).toEqual([]);
      });
    } finally {
      await project.close();
    }
  }, 240_000);

  test("a direct load of a path the authored Router does not match renders in the browser with the default page", async () => {
    const project = await openProject([r1]);
    try {
      await project.promote(0);
      await withPage(async (tab, _seen, errors) => {
        // The server render finds no match and answers `csr`: the document carries no server root.
        const response = await tab.goto(`${project.service.browserUrl}nowhere`);
        expect(await response!.text()).not.toContain("data-ssr-root");
        await expect
          .poll(() => tab.locator("[data-karst-not-found]").textContent())
          .toContain("There's no page at /nowhere yet.");
        expect(
          await tab.evaluate(() => ({
            hosts: document.querySelectorAll("[data-app-host]").length,
            ssrRoots: document.querySelectorAll("[data-ssr-root]").length,
            label: document.getElementById("label"),
            notice: document.querySelector("output[data-project-diagnostic]")?.textContent ?? null,
          })),
        ).toEqual({ hosts: 1, ssrRoots: 0, label: null, notice: null });
        // Its link renders the landing in place.
        await tab.locator("[data-karst-not-found] a").click();
        await settled(tab, "r1");
        expect(new URL(tab.url()).pathname).toBe("/");
        expect(errors).toEqual([]);
      });
    } finally {
      await project.close();
    }
  }, 240_000);

  test("an early query outlives a sibling held past the attachment grace and attaches once without refetch", async () => {
    const clock = controlledClock();
    let reachedSlow!: () => void;
    const slowReached = new Promise<void>((resolve) => {
      reachedSlow = resolve;
    });
    let releaseSlow!: () => void;
    const slowHeld = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    const project = await openProject([g1], {
      clock,
      read: async (call) => {
        if (call.args[0] !== "y") return querySnapshot(call, "loaded x", "binding-early");
        reachedSlow();
        await slowHeld;
        return querySnapshot(call, "slow y", "binding-slow");
      },
    });
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        const navigation = tab.goto(project.service.browserUrl);
        await slowReached;
        await expect
          .poll(() => project.queryCalls.map((call) => call.args[0]).sort())
          .toEqual(["x", "y"]);
        // Past the host's pending-attachment grace, inside the render deadline.
        expect(QUERY_REFRESH_DISCONNECT_GRACE_MS + 1_000).toBeLessThan(
          UI_BOOTSTRAP_RENDER_DEADLINE_MS,
        );
        clock.advance(QUERY_REFRESH_DISCONNECT_GRACE_MS + 1_000);
        releaseSlow();
        expect((await navigation)?.status()).toBe(200);
        await settled(tab, "g1");
        // Hydrated values render when their attachment answers, which may follow the settled label.
        await tab.waitForFunction(
          () =>
            document.getElementById("summary")?.textContent === "loaded x" &&
            document.getElementById("slow")?.textContent === "slow y",
          undefined,
          { timeout: 15_000 },
        );
        const attemptId = project.opens[0]!.attemptId;
        await expect.poll(() => project.settles).toEqual([{ attemptId, outcome: "transferred" }]);
        // Each hydrated binding attached exactly once under the attempt; no browser read.
        const attached = project.forwards.filter((call) => call.path === "/_server/query-refresh");
        expect(attached.every((call) => call.attempt === attemptId)).toBe(true);
        expect(
          attached
            .flatMap((call) => (JSON.parse(call.body) as { bindings: string[] }).bindings)
            .sort(),
        ).toEqual(["binding-early", "binding-slow"]);
        expect(project.forwards.filter((call) => call.method === "GET")).toEqual([]);
        expect(project.queryCalls).toHaveLength(2);
        expect(seen.filter((request) => request.navigation)).toHaveLength(1);
        // A later refresh is the ordinary managed path.
        project.setQueryValue("loaded y");
        for (const stream of project.refreshStreams) {
          stream.refresh();
        }
        await tab.waitForFunction(
          () => document.getElementById("summary")?.textContent === "loaded y",
          undefined,
          { timeout: 15_000 },
        );
        expect(project.forwards.filter((call) => call.method === "GET").length).toBeGreaterThan(0);
        expect(errors).toEqual([]);
      });
    } finally {
      releaseSlow();
      await project.close();
    }
  }, 240_000);
});

/** The client modules `release` serves that `predecessor` does not: what a successor adds. */
const successorModules = (release: Release, predecessor: Release): Set<string> => {
  const paths = (of: Release) =>
    new Set(
      (of.publication.material.files as readonly ProjectPublishedFile[])
        .filter((entry) => entry.role === "client-module")
        .map((entry) => entry.servedPath),
    );
  const before = paths(predecessor);
  return new Set([...paths(release)].filter((path) => !before.has(path)));
};

const text = (page: Page, id: string) =>
  page.evaluate((key) => document.getElementById(key)?.textContent ?? null, id);

describe("streamed documents through the real gateway, stand-in host and production renderer", () => {
  /**
   * Opens `streamPage` with the first section's host read held: once the render has reached it,
   * the second section arrives, and the page has typed into the input outside both sections.
   */
  async function whileFirstPending(
    tab: Page,
    project: Awaited<ReturnType<typeof openProject>>,
    reads: ReturnType<typeof sectionReads>,
    secondArrives = true,
  ): Promise<void> {
    const navigation = tab.goto(project.service.browserUrl, { waitUntil: "commit" });
    await reads.reached("first");
    expect((await navigation)?.status()).toBe(200);
    if (secondArrives) {
      await tab.waitForFunction(
        () => document.getElementById("second")?.textContent === "second ready",
        undefined,
        { timeout: 30_000 },
      );
    }
    // The root is committed (the mount is no longer inert) before the user types.
    await tab.waitForFunction(
      () => document.querySelector("div[data-project-application]:not([inert])") !== null,
      undefined,
      { timeout: 30_000 },
    );
    await tab.locator("#draft").fill("typed");
    await tab.waitForFunction(() => document.getElementById("echo")?.textContent === "typed");
  }
  const typedKept = (tab: Page) =>
    tab.evaluate(() => ({
      same:
        (globalThis as unknown as { __ssr: { draft?: Element } }).__ssr.draft ===
        document.getElementById("draft"),
      value: (document.getElementById("draft") as HTMLInputElement | null)?.value ?? null,
      echo: document.getElementById("echo")?.textContent ?? null,
    }));
  const fetched = (seen: Seen[], path: string) =>
    seen.filter((request) => new URL(request.url).pathname === path);
  const noticeContains = (tab: Page, code: string) =>
    tab.waitForFunction(
      (expected) =>
        document
          .querySelector("output[data-project-diagnostic]")
          ?.textContent?.includes(expected) === true,
      code,
      { timeout: 30_000 },
    );

  test("the second section is hydrated and interactive before the first arrives; typing survives completion", async () => {
    const reads = sectionReads(["first"]);
    const project = await openProject([s1], { read: reads.read });
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        await whileFirstPending(tab, project, reads);
        // The second section's own state and memo respond while the first is still pending.
        await tab.locator("#bump").click();
        await tab.waitForFunction(() => document.getElementById("doubled")?.textContent === "2");
        expect(await text(tab, "wait-first")).toBe("wait");
        expect(await text(tab, "first")).toBeNull();
        // Not yet confirmed: no attempt transfer, no client-state exchange.
        expect(project.settles).toEqual([]);
        expect(fetched(seen, "/__karst/project/client-state")).toEqual([]);
        reads.answer("first");
        await tab.waitForFunction(
          () => document.getElementById("first")?.textContent === "first ready",
          undefined,
          { timeout: 30_000 },
        );
        const attemptId = project.opens[0]!.attemptId;
        await expect.poll(() => project.settles).toEqual([{ attemptId, outcome: "transferred" }]);
        await settled(tab, "s1");
        expect(await state(tab)).toMatchObject({
          hosts: 1,
          ssrRoots: 1,
          notice: null,
          labelColor: "rgb(37, 38, 39)",
        });
        expect(await typedKept(tab)).toEqual({ same: true, value: "typed", echo: "typed" });
        expect(await text(tab, "doubled")).toBe("2");
        expect(attemptOf(seen, "/__karst/project/client-state")).toEqual([attemptId]);
        expect(project.gateway.diagnostics).toEqual([]);
        expect(errors).toEqual([]);
      });
    } finally {
      reads.releaseAll();
      await project.close();
    }
  }, 240_000);

  // Pins a live query's memo above its boundary, hydrated before its value arrives, with no
  // module-cache timing. The sibling precedes the value by construction (`ui-render.ts`). The value
  // reaches the memo before `_fr` settles the boundary because the stream writes them in separate
  // scripts, with a microtask checkpoint between: added microtask hops are safe here, a delay past
  // that script is not, and the boundary then resumes with no value and misses its server nodes.
  const memoRoot = async (
    run: (
      tab: Page,
      project: Awaited<ReturnType<typeof openProject>>,
      reads: ReturnType<typeof sectionReads>,
      errors: string[],
    ) => Promise<void>,
  ): Promise<void> => {
    const reads = sectionReads(["first"]);
    const project = await openProject([ma1], { read: reads.read });
    try {
      await project.promote(0);
      await withPage(async (tab, _seen, errors) => {
        await whileFirstPending(tab, project, reads);
        await run(tab, project, reads, errors);
      });
    } finally {
      reads.releaseAll();
      await project.close();
    }
  };
  const dataReads = (project: Awaited<ReturnType<typeof openProject>>) =>
    project.forwards.filter((call) => call.path.startsWith("/_server/data/"));

  test("a live query's memo above its boundary adopts a value answered mid-stream", async () => {
    await memoRoot(async (tab, project, reads, errors) => {
      reads.answer("first");
      await tab.waitForFunction(
        () => document.getElementById("first")?.textContent === "first ready",
      );
      await expect
        .poll(() => project.settles.map((settle) => settle.outcome))
        .toEqual(["transferred"]);
      expect(dataReads(project)).toEqual([]);
      expect(await text(tab, "wait-first")).toBeNull();
      expect(await text(tab, "second")).toBe("second ready");
      expect(await typedKept(tab)).toEqual({ same: true, value: "typed", echo: "typed" });
      expect(await tab.locator("output[data-project-diagnostic]").count()).toBe(0);
      expect(project.gateway.diagnostics).toEqual([]);
      expect(errors).toEqual([]);
    });
  }, 240_000);

  test.each([
    [
      "a failed read",
      (_project: Awaited<ReturnType<typeof openProject>>, reads: ReturnType<typeof sectionReads>) =>
        reads.fault("first"),
    ],
    [
      "the render deadline",
      (project: Awaited<ReturnType<typeof openProject>>) => project.expire(0),
    ],
  ] as const)(
    "a live query's memo above its boundary reads again after %s; the rest of the page survives",
    async (_name, fail) => {
      await memoRoot(async (tab, project, reads, errors) => {
        fail(project, reads);
        await tab.waitForFunction(
          () => document.getElementById("first")?.textContent === "loaded x",
        );
        await expect
          .poll(() => project.settles.map((settle) => settle.outcome))
          .toEqual(["transferred"]);
        expect(dataReads(project)).toHaveLength(1);
        expect(await text(tab, "wait-first")).toBeNull();
        expect(await text(tab, "second")).toBe("second ready");
        expect(await typedKept(tab)).toEqual({ same: true, value: "typed", echo: "typed" });
        expect(await tab.locator("output[data-project-diagnostic]").count()).toBe(0);
        expect(project.gateway.diagnostics).toEqual([]);
        expect(errors).toEqual([]);
      });
    },
    240_000,
  );

  test("a live query's memo above its boundary keeps its section held when the answer breaks off", async () => {
    await memoRoot(async (tab, project) => {
      project.cut(0);
      await noticeContains(tab, "KST_SSR_DOCUMENT_NOT_ACCEPTED");
      expect(await text(tab, "wait-first")).toBe("wait");
      expect(await text(tab, "second")).toBe("second ready");
      expect(await typedKept(tab)).toEqual({ same: true, value: "typed", echo: "typed" });
      expect(dataReads(project)).toEqual([]);
    });
  }, 240_000);

  test("a host answer that breaks off with no terminal: held sections, KST_SSR_DOCUMENT_NOT_ACCEPTED incomplete, typed input survives", async () => {
    const reads = sectionReads(["first"]);
    const project = await openProject([s1], { read: reads.read });
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        await whileFirstPending(tab, project, reads);
        project.cut(0);
        await noticeContains(tab, "KST_SSR_DOCUMENT_NOT_ACCEPTED");
        // The gateway ended the attempt when the host answer broke off and recorded it once; the
        // browser's own KST_SSR_DOCUMENT_NOT_ACCEPTED report under the ended attempt is refused, not recorded twice.
        const attemptId = project.opens[0]!.attemptId;
        expect(eventsOf(project.activity, "ui-bootstrap-failed")).toEqual([
          expect.objectContaining({
            attemptId,
            outcome: "incomplete",
          }),
        ]);
        await expect
          .poll(() => attemptOf(seen, "/__karst/project/diagnostics"))
          .toEqual([attemptId]);
        expect(project.gateway.diagnostics).toEqual([]);
        // The held section never renders, even after its read would have answered.
        reads.answer("first");
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(await text(tab, "wait-first")).toBe("wait");
        expect(await text(tab, "first")).toBeNull();
        expect(await state(tab)).toMatchObject({ hosts: 1, ssrRoots: 1 });
        expect(await typedKept(tab)).toEqual({ same: true, value: "typed", echo: "typed" });
        // Hydrated UI stays live and nothing was confirmed. The only host exchange is the hydrated
        // second section's binding attachment, sent under the attempt while it was still arriving.
        await tab.locator("#bump").click();
        await tab.waitForFunction(() => document.getElementById("doubled")?.textContent === "2");
        expect(fetched(seen, "/__karst/project/client-state")).toEqual([]);
        expect(project.forwards).toEqual([
          {
            method: "POST",
            path: "/_server/query-refresh",
            attempt: attemptId,
            body: JSON.stringify({ bindings: ["binding-second"] }),
          },
        ]);
        expect(project.settles.map((settle) => settle.outcome)).not.toContain("transferred");
        expect(errors).toEqual([]);
      });
    } finally {
      reads.releaseAll();
      await project.close();
    }
  }, 240_000);

  test("a fragment that fails mid-stream renders fresh at once and is reported recovered only after the terminal", async () => {
    const reads = sectionReads(["first"]);
    const project = await openProject([sf1], { read: reads.read });
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        await whileFirstPending(tab, project, reads);
        await tab.waitForFunction(
          () => document.getElementById("flaky")?.textContent === "fresh",
          undefined,
          { timeout: 30_000 },
        );
        const recovery = () => eventsOf(project.activity, "ui-bootstrap-recovery");
        // Before the terminal the failure is not yet on record and nothing was reported.
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(fetched(seen, "/__karst/project/bootstrap-recovery")).toEqual([]);
        expect(eventsOf(project.activity, "ui-bootstrap-fragment-failed")).toEqual([]);
        reads.answer("first");
        const attemptId = project.opens[0]!.attemptId;
        await expect.poll(recovery).toHaveLength(1);
        expect(recovery()[0]).toMatchObject({ attemptId, outcome: "recovered" });
        const failed = eventsOf(project.activity, "ui-bootstrap-fragment-failed");
        expect(failed).toEqual([
          expect.objectContaining({ attemptId, fragmentId: recovery()[0]!.fragmentId }),
        ]);
        expect(project.activity.indexOf(failed[0]!)).toBeLessThan(
          project.activity.indexOf(recovery()[0]!),
        );
        // Playwright reports a request over CDP, which can trail the gateway that recorded it.
        await expect
          .poll(() => attemptOf(seen, "/__karst/project/bootstrap-recovery"))
          .toEqual([attemptId]);
        await expect.poll(() => project.settles).toEqual([{ attemptId, outcome: "transferred" }]);
        expect(await typedKept(tab)).toEqual({ same: true, value: "typed", echo: "typed" });
        expect(await text(tab, "first")).toBe("first ready");
        expect(errors.every((message) => message === "Internal Server Error")).toBe(true);
      });
    } finally {
      reads.releaseAll();
      await project.close();
    }
  }, 240_000);

  test("a server-function deadline in a delayed section fails only that section; the browser recovers it and the document completes", async () => {
    const reads = sectionReads(["first"]);
    const project = await openProject([s1], { read: reads.read });
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        await whileFirstPending(tab, project, reads);
        reads.fault("first");
        // The fresh browser render at the section's boundary reads through `/_server` normally.
        await tab.waitForFunction(
          () => document.getElementById("first")?.textContent === "loaded x",
          undefined,
          { timeout: 30_000 },
        );
        const attemptId = project.opens[0]!.attemptId;
        const recovery = () => eventsOf(project.activity, "ui-bootstrap-recovery");
        await expect.poll(recovery).toHaveLength(1);
        expect(recovery()[0]).toMatchObject({ attemptId, outcome: "recovered" });
        // The original fault is on record as a failed fragment, not as a refusal.
        expect(eventsOf(project.activity, "ui-bootstrap-fragment-failed")).toEqual([
          expect.objectContaining({
            attemptId,
            fragmentId: recovery()[0]!.fragmentId,
            diagnostic: expect.objectContaining({ code: "KST_SERVER_DEADLINE_EXCEEDED" }),
          }),
        ]);
        expect(eventsOf(project.activity, "ui-bootstrap-failed")).toEqual([]);
        await expect.poll(() => project.settles).toEqual([{ attemptId, outcome: "transferred" }]);
        await settled(tab, "s1");
        expect(await state(tab)).toMatchObject({ hosts: 1, ssrRoots: 1, notice: null });
        expect(await typedKept(tab)).toEqual({ same: true, value: "typed", echo: "typed" });
        expect(await text(tab, "second")).toBe("second ready");
        await expect
          .poll(() => attemptOf(seen, "/__karst/project/bootstrap-recovery"))
          .toEqual([attemptId]);
        expect(project.gateway.diagnostics).toEqual([]);
        expect(errors.every((message) => message === "Internal Server Error")).toBe(true);
      });
    } finally {
      reads.releaseAll();
      await project.close();
    }
  }, 240_000);

  // S3B has no second document path: `delivery.ssr: true` always streams. "Buffered" is therefore
  // the same streamed document drained whole before the browser parses any of it.
  test("the same source delivered whole and progressively settles to the same content, interactions, query results, error ownership and lifetime", async () => {
    const disposed: string[] = [];
    (globalThis as { __parityDisposed?: string[] }).__parityDisposed = disposed;
    const run = async (delivery: "whole" | "progressive") => {
      disposed.length = 0;
      const reads = sectionReads(["first"]);
      const project = await openProject([p1], { read: reads.read });
      try {
        await project.promote(0);
        return await withPage(async (tab, seen, errors) => {
          let drained: string | undefined;
          if (delivery === "whole") {
            await tab.route(
              (url) => url.pathname === "/",
              async (route) => {
                const response = await route.fetch();
                drained = await response.text();
                await route.fulfill({ response, body: drained });
              },
            );
          }
          const navigation = tab.goto(project.service.browserUrl, { waitUntil: "commit" });
          await reads.reached("first");
          if (delivery === "progressive") {
            expect((await navigation)?.status()).toBe(200);
            // Progressive: the second section is visible and live while the first is still pending.
            await tab.waitForFunction(
              () => document.getElementById("second")?.textContent === "second ready",
              undefined,
              { timeout: 30_000 },
            );
            expect(await text(tab, "wait-first")).toBe("wait");
            reads.answer("first");
          } else {
            reads.answer("first");
            expect((await navigation)?.status()).toBe(200);
            // Whole: nothing was parsed before the terminal witness had been written.
            expect(drained).toContain("data-bootstrap-witness");
            expect(drained).toContain("first ready");
          }
          const attemptId = project.opens[0]!.attemptId;
          await tab.waitForFunction(
            () =>
              document.getElementById("first")?.textContent === "first ready" &&
              document.getElementById("flaky")?.textContent === "fresh",
            undefined,
            { timeout: 30_000 },
          );
          await expect
            .poll(() => eventsOf(project.activity, "ui-bootstrap-recovery"))
            .toHaveLength(1);
          await expect.poll(() => project.settles).toEqual([{ attemptId, outcome: "transferred" }]);
          await settled(tab, "p1");
          await tab.locator("#bump").click();
          await tab.waitForFunction(() => document.getElementById("doubled")?.textContent === "2");
          await tab.locator("#draft").fill("typed");
          await tab.waitForFunction(() => document.getElementById("echo")?.textContent === "typed");
          const visible = await tab.evaluate(() =>
            Object.fromEntries(
              [
                "label",
                "first",
                "second",
                "doubled",
                "flaky",
                "owned",
                "owned-value",
                "echo",
                "wait-first",
                "wait-second",
                "wait-flaky",
                "wait-owned",
              ].map((id) => [id, document.getElementById(id)?.textContent ?? null]),
            ),
          );
          const unattempted = (event: object) => JSON.stringify({ ...event, attemptId: undefined });
          const sorted = (values: string[]) => values.sort();
          await new Promise((resolve) => setTimeout(resolve, 300));
          return {
            visible,
            page: await state(tab),
            // Query results: the server read each section once and the browser attached each
            // hydrated binding once under the attempt, with no refetch.
            serverReads: sorted(project.queryCalls.map((call) => String(call.args[0]))),
            forwards: sorted(
              project.forwards.map((forward) =>
                JSON.stringify({
                  ...forward,
                  attempt: forward.attempt === attemptId ? "<attempt>" : forward.attempt,
                }),
              ),
            ),
            // Error ownership: one failed fragment recovered in the browser, one authored handled error.
            ownership: sorted(
              project.activity
                .filter(
                  (event) =>
                    event.kind.startsWith("ui-bootstrap-") || event.kind === "browser-diagnostic",
                )
                .map(unattempted),
            ),
            // Managed lifetime: one lease handed to the browser; every server section owner disposed.
            settles: project.settles.map((settle) => settle.outcome),
            log: project.log.map((entry) => entry.replace(attemptId, "<attempt>")),
            serverDisposed: sorted([...disposed]),
            recoveryReports: attemptOf(seen, "/__karst/project/bootstrap-recovery").length,
            gatewayDiagnostics: project.gateway.diagnostics,
            errors: errors.filter((message) => message !== "Internal Server Error"),
          };
        });
      } finally {
        reads.releaseAll();
        await project.close();
      }
    };
    try {
      const whole = await run("whole");
      const progressive = await run("progressive");
      expect(progressive).toEqual(whole);
      expect(whole.visible).toEqual({
        label: "p1",
        first: "first ready",
        second: "second ready",
        doubled: "2",
        flaky: "fresh",
        owned: "owned",
        "owned-value": null,
        echo: "typed",
        "wait-first": null,
        "wait-second": null,
        "wait-flaky": null,
        "wait-owned": null,
      });
      expect(whole.page).toMatchObject({ hosts: 1, ssrRoots: 1, notice: null });
      expect(whole.serverReads).toEqual(["first", "second"]);
      expect(whole.forwards.map((forward) => JSON.parse(forward) as unknown)).toEqual([
        // Both hydrated queries attach on one request, newest first.
        {
          method: "POST",
          path: "/_server/query-refresh",
          attempt: "<attempt>",
          body: JSON.stringify({ bindings: ["binding-second", "binding-first"] }),
        },
      ]);
      const kinds = whole.ownership
        .map((event) => (JSON.parse(event) as { kind: string }).kind)
        .sort();
      expect(kinds).toEqual([
        "ui-bootstrap-fragment-failed",
        "ui-bootstrap-handled-error",
        "ui-bootstrap-recovery",
      ]);
      expect(whole.settles).toEqual(["transferred"]);
      expect(whole.serverDisposed).toEqual(["first", "flaky", "owned", "second"]);
      expect(whole.recoveryReports).toBe(1);
      expect(whole.gatewayDiagnostics).toEqual([]);
      expect(whole.errors).toEqual([]);
    } finally {
      delete (globalThis as { __parityDisposed?: string[] }).__parityDisposed;
    }
  }, 300_000);

  // After a deadline the terminal guard rejects each pending section as a server-failed fragment (kernel
  // `_$HY.fr.reject`), so each takes the ordinary recovery path: a fresh render at its boundary with an
  // ordinary browser read, and one recovery report per section. Two pending sections cover one.
  test("a deadline witness with 2 pending sections recovers each natively and reports each once", async () => {
    const pending = ["first", "second"] as const;
    const reads = sectionReads(pending);
    const project = await openProject([s1], { read: reads.read });
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        await whileFirstPending(tab, project, reads, false);
        await reads.reached("second");
        project.expire(0);
        for (const id of pending) {
          await tab.waitForFunction(
            (key) => document.getElementById(key)?.textContent === "loaded x",
            id,
            { timeout: 30_000 },
          );
        }
        const attemptId = project.opens[0]!.attemptId;
        const recovery = () => eventsOf(project.activity, "ui-bootstrap-recovery");
        await expect.poll(recovery).toHaveLength(pending.length);
        expect(
          recovery().every(
            (event) => event.attemptId === attemptId && event.outcome === "recovered",
          ),
        ).toBe(true);
        // One recorded failure per pending section, each confirmed by exactly one report.
        const failed = eventsOf(project.activity, "ui-bootstrap-fragment-failed");
        expect(failed.map((event) => event.fragmentId).sort()).toEqual(
          recovery()
            .map((event) => event.fragmentId)
            .sort(),
        );
        expect(failed.every((event) => event.attemptId === attemptId)).toBe(true);
        await expect
          .poll(() => attemptOf(seen, "/__karst/project/bootstrap-recovery"))
          .toEqual(pending.map(() => attemptId));
        await expect.poll(() => project.settles).toEqual([{ attemptId, outcome: "transferred" }]);
        await settled(tab, "s1");
        expect(await state(tab)).toMatchObject({ hosts: 1, ssrRoots: 1, notice: null });
        expect(await typedKept(tab)).toEqual({ same: true, value: "typed", echo: "typed" });
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(recovery()).toHaveLength(pending.length);
        expect(project.gateway.diagnostics).toEqual([]);
        expect(errors).toEqual([]);
      });
    } finally {
      reads.releaseAll();
      await project.close();
    }
  }, 240_000);

  /** Opens `streamPage` and refuses the first section's read after the shell. */
  async function refusedPage(
    tab: Page,
    project: Awaited<ReturnType<typeof openProject>>,
    reads: ReturnType<typeof sectionReads>,
  ): Promise<void> {
    await whileFirstPending(tab, project, reads);
    reads.refuse("first");
    await noticeContains(tab, "KST_SSR_REFUSED_AFTER_SHELL");
  }

  test("a refused document keeps adopted UI live, calls no action, holds the refused section, and a Router link is a document navigation", async () => {
    const reads = sectionReads(["first"]);
    const project = await openProject([s1], { read: reads.read });
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        await refusedPage(tab, project, reads);
        expect(eventsOf(project.activity, "ui-bootstrap-failed")).toEqual([
          expect.objectContaining({
            attemptId: project.opens[0]!.attemptId,
            outcome: "refused-after-shell",
            diagnostic: expect.objectContaining({
              code: "KST_SSR_REFUSED_AFTER_SHELL",
              repair: expect.objectContaining({
                params: expect.objectContaining({ cause: "KST_ACTION_DURING_RENDER" }),
              }),
            }),
          }),
        ]);
        // Adopted memos and handlers stay live.
        await tab.locator("#bump").click();
        await tab.waitForFunction(() => document.getElementById("doubled")?.textContent === "2");
        await tab.locator("#draft").fill("still live");
        await tab.waitForFunction(
          () => document.getElementById("echo")?.textContent === "still live",
        );
        // A managed action reaches neither the gateway nor the host: it is refused in the page.
        // The only host exchange is the hydrated second section's binding attachment, sent under
        // the attempt while the document was still arriving.
        await tab.locator("#save").click();
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(
          seen.filter((request) => new URL(request.url).pathname.startsWith("/_server/data/")),
        ).toEqual([]);
        expect(project.forwards).toEqual([
          {
            method: "POST",
            path: "/_server/query-refresh",
            attempt: project.opens[0]!.attemptId,
            body: JSON.stringify({ bindings: ["binding-second"] }),
          },
        ]);
        expect(fetched(seen, "/__karst/project/client-state")).toEqual([]);
        expect(await text(tab, "wait-first")).toBe("wait");
        expect(await state(tab)).toMatchObject({ hosts: 1, ssrRoots: 1 });
        // The Router would render `/about` client-side; the refused page loads it as a document.
        await tab.locator("#go").click();
        await settled(tab, "about");
        expect(new URL(tab.url()).pathname).toBe("/about");
        expect(
          seen
            .filter((request) => request.navigation)
            .map((request) => new URL(request.url).pathname),
        ).toEqual(["/", "/about"]);
        expect(project.opens.map((open) => new URL(open.url).pathname)).toEqual(["/", "/about"]);
        expect(errors).toEqual([]);
      });
    } finally {
      reads.releaseAll();
      await project.close();
    }
  }, 240_000);

  test("on a refused document a held section re-created by an ancestor never runs, and a programmatic Router navigation is a document navigation", async () => {
    const reads = sectionReads(["first"]);
    const project = await openProject([sr1], { read: reads.read });
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        await refusedPage(tab, project, reads);
        const refusedDocument = await tab.evaluate(() => String(performance.timeOrigin));
        // An ancestor re-creates the held section's boundary: it keeps its fallback.
        await tab.locator("#toggle").click();
        await tab.waitForFunction(() => document.getElementById("wait-first") === null);
        await tab.locator("#toggle").click();
        await tab.waitForFunction(
          () => document.getElementById("wait-first")?.textContent === "wait",
        );
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(await text(tab, "first")).toBeNull();
        expect(await r11Runs(tab)).toEqual([]);
        // `navigate("/about")`: the Router never renders `/about` in the refused page; the
        // document navigates, and the server renders it.
        await tab.locator("#nav").click();
        await settled(tab, "about");
        expect(new URL(tab.url()).pathname).toBe("/about");
        const runs = await r11Runs(tab);
        expect(runs.filter((run) => run.endsWith(`@${refusedDocument}`))).toEqual([]);
        expect(runs).toEqual([expect.stringMatching(/^about@/u)]);
        expect(
          seen
            .filter((request) => request.navigation)
            .map((request) => new URL(request.url).pathname),
        ).toEqual(["/", "/about"]);
        expect(project.opens.map((open) => new URL(open.url).pathname)).toEqual(["/", "/about"]);
        expect(errors).toEqual([]);
      });
    } finally {
      reads.releaseAll();
      await project.close();
    }
  }, 240_000);

  test("a refused document reloads into the next promotion", async () => {
    const reads = sectionReads(["first"]);
    const project = await openProject([s1, s2], { read: reads.read });
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        await refusedPage(tab, project, reads);
        await project.promote(1);
        await settled(tab, "s2");
        expect(seen.filter((request) => request.navigation)).toHaveLength(2);
        expect(project.opens.map((open) => open.versionId)).toEqual([s1.versionId, s2.versionId]);
        expect(await state(tab)).toMatchObject({
          hosts: 1,
          ssrRoots: 1,
          notice: null,
          labelColor: "rgb(40, 41, 42)",
        });
        await tab.waitForFunction(
          () => document.getElementById("first")?.textContent === "first ready",
        );
        expect(errors).toEqual([]);
      });
    } finally {
      reads.releaseAll();
      await project.close();
    }
  }, 240_000);

  test("a promotion while fragments arrive lets no successor module in before the terminal, then catches up in place", async () => {
    const reads = sectionReads(["first"]);
    const project = await openProject([s1, s2], { read: reads.read });
    const added = successorModules(s2, s1);
    expect(added.size).toBeGreaterThan(0);
    try {
      await project.promote(0);
      await withPage(async (tab, seen, errors) => {
        await whileFirstPending(tab, project, reads);
        await project.promote(1);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        expect(seen.filter((request) => added.has(new URL(request.url).pathname))).toEqual([]);
        expect(await text(tab, "label")).toBe("s1");
        expect(project.settles).toEqual([]);
        reads.answer("first");
        await settled(tab, "s2");
        const attemptId = project.opens[0]!.attemptId;
        await expect.poll(() => project.settles).toEqual([{ attemptId, outcome: "transferred" }]);
        expect(
          seen.filter((request) => added.has(new URL(request.url).pathname)).length,
        ).toBeGreaterThan(0);
        // In place: one document, the typed input and the hydrated section kept.
        expect(seen.filter((request) => request.navigation)).toHaveLength(1);
        expect(project.opens).toHaveLength(1);
        expect(await typedKept(tab)).toEqual({ same: true, value: "typed", echo: "typed" });
        expect(await text(tab, "first")).toBe("first ready");
        expect(await state(tab)).toMatchObject({ hosts: 1, labelColor: "rgb(40, 41, 42)" });
        expect(errors).toEqual([]);
      });
    } finally {
      reads.releaseAll();
      await project.close();
    }
  }, 240_000);
});
