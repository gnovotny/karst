import { withOpenQuestions } from "./helpers/open-questions";
import { CONVERSATION_PATHS_V1 } from "@karst/chat/protocol";
import { createAuthoringGateway } from "./helpers/author-gateway.js";
import { fakeProgramChild } from "./helpers/program-child.js";
import { permissiveCreateCheckForTest, permissiveProgramIdsForTest } from "./permissive-ids.js";
import { createProgramQuestions } from "../src/program-questions.js";
import { resolveResultType } from "@karst/nf-transform";
import {
  encodeTransportTuple,
  encodeOperationResult,
  PARTIAL_PREVIEW_HEADER,
} from "@karst/server-operation";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import type { ReleaseImageId } from "@karst/atlas";
import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";
import { projectAssetContentIdV1 } from "@karst/authoring/project-session";
import {
  INTERPRETED_HAVE_HEADER_V1,
  INTERPRETED_SUCCESSOR_PATH_V1,
  PROJECT_BROWSER_ATTACHMENT_STATUS_PATH,
  PROJECT_BROWSER_CLIENT_HEADER,
  PROJECT_BROWSER_DIAGNOSTIC_PATH,
  PROJECT_BROWSER_PAGE_EVENTS_PATH,
  PROJECT_BROWSER_PROJECT_HEADER,
  PROJECT_BROWSER_PUBLICATION_HEADER,
  PROJECT_BROWSER_REVISION_HEADER,
  PROJECT_BROWSER_STYLESHEET_HEADER,
  PROJECT_BROWSER_PATHS_V1,
  PROJECT_BROWSER_TAB_HEADER,
  PROJECT_BROWSER_VERSION_HEADER,
  PROJECT_SHELL_IDENTITY_HEADER,
  ownProjectBrowserBootHoldV1,
  ownProjectBrowserReleaseEventV1,
  ownProjectBrowserReleaseV1,
  ownProjectBrowserSnapshotV1,
  projectBrowserBootHoldV1,
  type ProjectBrowserCursorV1,
  type ProjectBrowserReleaseV1,
  type ProjectBrowserSnapshotV1,
} from "@karst/browser-shell/project-browser-protocol";
import {
  PROGRAM_GENERATION_PATHS_V1,
  PROGRAM_PATHS_V1,
} from "@karst/browser-shell/program-protocol";
import {
  PROJECT_BOOTSTRAP_ATTEMPT_HEADER,
  PROJECT_BOOTSTRAP_RECOVERY_PATH,
  PROJECT_RELOAD_TARGET_PATH,
  PROJECT_USER_TAG_HEADER,
  PROJECT_USER_TAG_PATH,
  grantDigest,
  ownBootstrapRefusalRecordV1,
  ownBootstrapTerminalWitnessV1,
  ownProjectBootstrapRecoveryRecordedV1,
  ownProjectBootstrapRefusalV1,
  ownProjectBrowserBootstrapV1,
  ownProjectReloadTargetGrantV1,
  type BootstrapAttemptIdV1,
  type ProjectBrowserBootstrapV1,
} from "@karst/browser-shell/project-bootstrap-protocol";
import {
  ProjectShellAssets,
  projectShellAssetsFromData,
  type ProjectShellPanelLibraryV1,
} from "@karst/browser-shell/project-shell-assets";
import { createProjectBrowserTransport } from "@karst/browser-shell/project-browser-transport";
import {
  STREAM_MUX_CONTROL_MAX_BYTES,
  STREAM_MUX_CONTROL_PATH,
  STREAM_MUX_PATH,
} from "@karst/browser-shell/stream-mux-protocol";
import {
  UI_BOOTSTRAP_ATTEMPT_HEADER,
  UI_BOOTSTRAP_HYDRATION_SCRIPT_V1,
  type UiBootstrapAttemptIdV1,
  type UiBootstrapBoundaryV1,
  type UiBootstrapDiagnosticV1,
  type UiBootstrapFailedFragmentV1,
  type UiBootstrapFrameV1,
  type UiBootstrapHandledErrorV1,
  type UiBootstrapOpenRequestV1,
  type UiBootstrapShellFactsV1,
  type UiBootstrapReserveRequestV1,
  type UiBootstrapReserveResultV1,
  type UiBootstrapSettleRequestV1,
} from "@karst/app-host/ui-bootstrap-protocol";
import { createServer } from "node:http";
import { createHttpStorageRuntime } from "../../catalog/src/solid/storage-runtime.js";
import {
  UI_COVERAGE_CONTINUATION_HEADER,
  UI_COVERAGE_CREDENTIAL_HEADER,
  decodeUiCoverageContinuationV1,
  uiCoverageCredentialV1,
} from "@karst/app-host/ui-delivery-host-protocol";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ownPreviewResponseV1,
  PREVIEW_FOCUS_MAX_BYTES,
  PREVIEW_STYLE_HEADER_V1,
  PREVIEW_STYLE_PATH_V1,
} from "@karst/browser-shell/preview-protocol";
import { classifyRoute, routeRefusal } from "../src/project-route-gate.js";
import { openProjectAuth, type PlatformRole, type ProjectAuth } from "@karst/auth";
import {
  createUserAssertionSigner,
  createUserAssertionVerifier,
  USER_ASSERTION_LIFETIME_SEC,
  type UserAssertionClaims,
} from "@karst/app-host/user-assertion";
import {
  QUERY_BINDING_CLOSE_PATH_V1,
  USER_ASSERTION_HEADER,
} from "@karst/app-host/user-assertion-protocol";

import { projectPromotionAuthorityFailed } from "../src/diagnostics.js";
import { inspectProjectPromotionStatus } from "../src/runtime.js";
import { canonicalDigest } from "../src/atomic-store.js";
import { canonicalPublicationJson } from "../src/publication-receipt.js";
import { SERVER_FUNCTION_MAX_BODY_BYTES } from "@karst/app-host/server-function-path";
import {
  HTTP_ENTRY_MAX_BODY_BYTES,
  HTTP_ENTRY_PAGE_FALL_THROUGH_HEADER,
  HTTP_ENTRY_PUBLIC_ORIGIN_CREDENTIAL_HEADER,
  HTTP_ENTRY_PUBLIC_ORIGIN_HEADER,
  httpEntryPublicOriginCredentialV1,
} from "@karst/app-host/http-entry-protocol";
import {
  encodeEvent,
  PROJECT_BROWSER_BOUNDS_V1,
  ProjectHostControlRefusedError,
} from "../src/gateway/shared.js";
import {
  createLocalProcessProjectBrowserApplicationAuthority,
  projectBrowserHttpHandler,
  startProjectBrowserService,
  type ProjectBrowserApplicationAuthority,
  type ProjectBrowserDependencyPortV1,
  type ProjectBrowserUiDeliveryHostAuthority,
  type ProjectProgramGenerationPort,
  type ProjectProgramLifetimePort,
} from "../src/project-browser-service.js";
import { rememberLevelOutcome } from "../src/gateway/ui-delivery.js";
import { createProgramLifetimes } from "../src/program-lifetimes.js";
import { createProgramActivations } from "../src/program-activations.js";
import {
  createProgramGeneration,
  type ProgramGenerationChange,
} from "../src/program-generation.js";
import { createProgramIds, type ProgramNameChange } from "../src/program-ids.js";
import type { ProgramId } from "@karst/authoring-surface/program-id";
import { missingProgramDiagnostic } from "../src/program-reconciler.js";
import { createProgramSaver } from "../src/program-save.js";
import { createSourceTargetQueueV1 } from "../src/source-target-authoring.js";
import type { ProgramRun } from "../src/program-generation-store.js";
import { reserveLoopbackPort } from "../src/local-process-lifecycle.js";
import type { ProjectActivityEmit, ProjectActivityEventV1 } from "../src/activity.js";
import type { RenderReport } from "../src/render-evidence.js";
import {
  projectBrowserReopenRequest,
  type ProjectBrowserReopenRequest,
  type ProjectPromotionRecord,
} from "../src/project-promotion.js";
import * as publicationStore from "../src/publication-store.js";
import * as publicationReader from "../src/publication-reader.js";
import type { ProjectPublishedFile } from "../src/publication-store.js";
import type { ProgramStyleServiceV1 } from "../src/program-styles.js";
import {
  issuedRecordOfPreparedV1,
  issueInterpretedSuccessorV1,
  type IssuedRecordV1,
} from "../src/interpreted-successor-issuer.js";
import {
  createPostedIssuedRecordRetentionV1,
  type PostedPublicationV1,
} from "../src/publication-crossing.js";
import { prepareApplicationClient } from "@karst/client-compiler/session-compile";
import { normalizeProjectModules } from "@karst/nf-transform";
import {
  decodeNfRecordV1,
  decodeNfSuccessorV1,
  decodeNfUnitV1,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import type { PreparedNfRecord } from "@karst/nf-interpreter";
import { admitUiPlanV1, clientDataUrl, uiPlanPartsV1 } from "@karst/atlas";
import type {
  ProgramActivationCallRequest,
  ProgramActivationOpenRequest,
  ProgramActivationOpenResult,
  ProgramActivationRebindRequest,
  ProgramActivationRebindResult,
  ProgramActivationStreamRequest,
  ProgramActivationStreamResult,
  ProgramActivationUpdatedRequest,
  ProgramActivationUpdatedResult,
  ProgramActivationUpdateRequest,
  ProgramActivationUpdateResult,
  ProgramEndedStatus,
} from "../src/program-activation-port.js";
import type { ProgramStatus } from "../src/program-reconciler.js";
import type { ProgramActivationOwnerV1 } from "../src/program-requests.js";

/** An ended ephemeral program's KST_PROGRAM_ENDED. */
const ENDED_DIAGNOSTIC = Object.freeze({
  code: "KST_PROGRAM_ENDED",
  fault: "user" as const,
  message: "Program gone has ended",
  repair: Object.freeze({
    id: "generate-fresh-program",
    params: Object.freeze({ reason: "released", programId: "gone" }),
  }),
});
// The workspace routes run over the real attached-agent ingress.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AcceptedProjectRevisionV3 } from "@karst/authoring";
import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";
import {
  PROGRAM_WORKSPACE_GENERATION_PATHS_V1,
  PROGRAM_WORKSPACE_PATHS_V1,
  ownProgramWorkspaceDiscardV1,
  ownProgramWorkspaceGenerationV1,
  ownProgramWorkspaceHistoryV1,
  ownProgramWorkspaceProgramsV1,
  ownProgramWorkspaceRestoreV1,
  ownProgramWorkspaceSaveV1,
  ownProgramWorkspaceStartV1,
} from "@karst/helm/workspace-protocol";
import { programMaterialCodecV1 } from "../src/program-assembly.js";
import { FsProgramGenerationStore } from "../src/program-generation-store.js";
import { createProgramIngress } from "../src/program-ingress.js";
import { createProgramRestore } from "../src/program-promotion.js";
import { createProgramService, type ProgramServicePorts } from "../src/program-service.js";
import { FsProgramStore, type ProjectInstanceId } from "../src/program-store.js";
import { createProgramWorkspace, type ProgramWorkspacePort } from "../src/program-workspace.js";
import { acquireProjectMutationLease } from "../src/mutation-lease.js";
import type {
  ProjectBrowserGatewayOptions,
  ProjectGatewayAuth,
} from "../src/project-browser-service.js";
import type { AttachmentStateV1 } from "../src/attachment-coordinator.js";
import {
  createServedRelease,
  type CreateServedReleaseOptionsV1,
  type ServedRefusalV1,
  type ServedReleaseUpdateV1,
} from "../src/served-release.js";
import { createProjectSourcePreviewServerSessionsV1 } from "../src/project-source-preview-server.js";
import { NO_PREVIEW_SHAPE } from "@karst/app-host/project-service-child-channels";
import {
  type AuthoringEventPortV1,
  type AuthoringEventV1,
  createAuthoringEvents,
} from "../src/authoring-events.js";
import {
  BASE as ATTACHMENT_BASE,
  composition as attachmentComposition,
  rowBadge,
  selectionAt,
} from "../../atlas/test/attachment-selection-fixtures";
import { acceptedServerArtifactFiles } from "./accepted-server-artifact-files.js";

const enc = new TextEncoder();
const PROJECT_ID = `npr2_b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const ORIGIN = "http://127.0.0.1:3000";

/** The real route table, and a stub auth's role read. */
/** A stub session's user id names their role; `plain` holds none. */
const stubRole = (userId: string) => (userId === "plain" ? null : (userId as PlatformRole));

const GATE_STUB = {
  routeGate: { classifyRoute, routeRefusal },
};

function digest(bytes: Uint8Array): `b3:${string}` {
  return hashCanonicalId("b3:", bytes);
}

function utf8File(
  storageKey: string,
  servedPath: string,
  role: ProjectPublishedFile["role"],
  bytes: Uint8Array,
): ProjectPublishedFile {
  return Object.freeze({
    storageKey,
    servedPath,
    role,
    encoding: "utf8",
    content: new TextDecoder().decode(bytes),
    digest: digest(bytes),
  });
}

/** `hasUiPlan`: the publication's accepted server artifact carries a UI plan. */
function fixture(
  seq: number,
  hasUiPlan = false,
  options: {
    readonly withoutLogo?: boolean;
    readonly serverOwnedUiPlan?: unknown;
    readonly moduleSource?: string;
    readonly serverOnlySuccessor?: boolean;
    readonly clientImageId?: `b3:${string}`;
    /** The interpreted record the client revision manifest names. */
    readonly interpretedRecord?: string;
    readonly clientData?: readonly {
      readonly path: string;
      readonly role?: ProjectPublishedFile["role"];
      readonly bytes?: Uint8Array;
    }[];
    /** The image's HTTP method table, published as its gateway file. */
    readonly httpEntries?: readonly { readonly method: string; readonly path: string }[];
    /** More `public/` files beside `logo.png`, with their admitted types. */
    readonly publicAssets?: readonly { readonly path: string; readonly mimeType: string }[];
    /** The launch's public `.env` values on the record; `null`: unknown, so omitted. Default `{}`. */
    readonly publicEnvironment?: Readonly<Record<string, string>> | null;
  } = {},
) {
  const acceptedHead = Object.freeze({
    sessionId: "session",
    walEpoch: "wal",
    seq,
    projectId: PROJECT_ID,
  });
  const acceptedRevisionId = `apr2_b3:${seq.toString(16).padStart(32, "0")}` as const;
  const acceptedRecordId = `aprr3_b3:${seq.toString(16).padStart(32, "0")}` as const;
  const versionId = `b3:${String((seq % 8) + 1).repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
  const publicationRef =
    `pp1_b3:${String((seq % 7) + 2).repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
  const moduleBytes = enc.encode(options.moduleSource ?? `export default ${seq};`);
  const library = [
    { url: `/m/${digest(moduleBytes).replace(":", "-")}.js`, hash: digest(moduleBytes) },
  ];
  const planParts =
    options.serverOwnedUiPlan === undefined
      ? undefined
      : uiPlanPartsV1(admitUiPlanV1(options.serverOwnedUiPlan));
  const revisionBytes = enc.encode(
    JSON.stringify(
      options.serverOwnedUiPlan === undefined
        ? {
            revision: 1,
            versionId,
            library,
            ...(options.interpretedRecord === undefined
              ? {}
              : {
                  interpreted: {
                    record: {
                      url: clientDataUrl(options.interpretedRecord),
                      hash: options.interpretedRecord,
                    },
                  },
                }),
          }
        : {
            revision: 6,
            versionId,
            library,
            uiPlanDataDigest: planParts!.index.id,
            uiPlanDigest: planParts!.index.id,
          },
    ),
  );
  const hostAndStyleSequence = options.serverOnlySuccessor === true ? 0 : seq;
  const styleBytes = enc.encode(`body{--release:${hostAndStyleSequence}}`);
  const clientImageId = options.clientImageId ?? digest(enc.encode(`client-authority-${seq}`));
  const styleDigest = digest(styleBytes);
  const compileInputId = hashCanonicalId("sci2_b3:", enc.encode(`compile-${hostAndStyleSequence}`));
  const artifactId = digest(enc.encode(`artifact-${hostAndStyleSequence}`));
  const revision = utf8File(
    "assets/client-revision.json",
    "/assets/client-revision.json",
    "client-manifest",
    revisionBytes,
  );
  const stylesheet = utf8File(
    `assets/style.${artifactId.slice(3)}.css`,
    `/__karst/stylesheet/${styleDigest.slice(3)}`,
    "browser-asset",
    styleBytes,
  );
  const assetBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47]);
  const image: ProjectPublishedFile = Object.freeze({
    storageKey: "project-assets/logo.png",
    servedPath: "/logo.png",
    role: "browser-asset",
    encoding: "base64",
    content: Buffer.from(assetBytes).toString("base64"),
    digest: digest(assetBytes),
  });
  const module = utf8File(
    `m/${digest(moduleBytes).replace(":", "-")}.js`,
    `/m/${digest(moduleBytes).replace(":", "-")}.js`,
    "client-module",
    moduleBytes,
  );
  const excluded = utf8File(
    "assets/catalog.json",
    "/assets/catalog.json",
    "client-manifest",
    enc.encode("{}"),
  );
  const clientData = (options.clientData ?? []).map(({ path, role, bytes }) =>
    utf8File(
      path.slice(1),
      path,
      role ?? "client-data",
      bytes ?? enc.encode(JSON.stringify({ path })),
    ),
  );
  const httpEntries =
    options.httpEntries === undefined
      ? []
      : [
          utf8File(
            "server/http-entries.json",
            "/__karst/internal/server/http-entries.json",
            "http-entries",
            enc.encode(
              canonicalPublicationJson({
                revision: 1,
                structureVersion: "hes1-fixture",
                entries: options.httpEntries,
              }),
            ),
          ),
        ];
  const publicAssets = (options.publicAssets ?? []).map(({ path, mimeType }) => {
    const bytes = enc.encode(path);
    const name = path.slice("public/".length);
    const file: ProjectPublishedFile = Object.freeze({
      storageKey: `project-assets/${name}`,
      servedPath: `/${name}`,
      role: "browser-asset",
      encoding: "base64",
      content: Buffer.from(bytes).toString("base64"),
      digest: digest(bytes),
    });
    const row = {
      path,
      contentId: projectAssetContentIdV1(bytes),
      digest: file.digest,
      byteLength: bytes.byteLength,
      mimeType,
    };
    return { file, row };
  });
  const published = [
    ...httpEntries,
    ...publicAssets.map(({ file }) => file),
    ...(options.withoutLogo === true
      ? [revision, stylesheet, module, excluded]
      : [revision, stylesheet, module, excluded, image]),
    ...clientData,
    ...(planParts === undefined
      ? []
      : [planParts.index, ...planParts.rows].map((part) =>
          utf8File(
            clientDataUrl(part.id).slice(1),
            clientDataUrl(part.id),
            "browser-asset",
            part.bytes,
          ),
        )),
  ];
  // The server artifact is a private part of the publication: no route serves its role.
  const files = Object.freeze(
    [
      ...published,
      ...acceptedServerArtifactFiles(hasUiPlan || options.serverOwnedUiPlan !== undefined),
    ].sort((left, right) =>
      left.storageKey < right.storageKey ? -1 : left.storageKey > right.storageKey ? 1 : 0,
    ),
  );
  // An owned publication, as serving re-owns one from its posted delta.
  const publication = publicationReader.ownPostedPublicationV1({
    receipt: {
      publicationRef,
      versionId,
      acceptedHead,
      acceptedRevisionId,
      projectId: PROJECT_ID,
      checkpointDigest: digest(enc.encode(`checkpoint-${seq}`)),
      carrier: { path: "src/app.tsx", moduleId: "app" },
      clientImageId,
      coldModule: { url: module.servedPath, hash: module.digest },
      styleAuthorityDigest: digest(enc.encode("style-authority")),
      stylesheetGraph: {
        selectedEntries: [],
        graphId: "graph",
        compileInputId,
        artifactId,
        cssDigest: stylesheet.digest,
      },
      compilerInputs: {
        installedGraphIdentity: digest(enc.encode("installed-graph")),
        sortedRequestedSpecifiers: [],
        baseClientLibraryHash: digest(enc.encode("base-library")),
        ecosystemCandidateDigest: null,
        ecosystemModuleHash: null,
        ecosystemModuleUrl: null,
        browserShellDigest: digest(enc.encode("browser-shell")),
      },
      builderInputDigest: digest(enc.encode("builder-input")),
      sourceOnly: { server: false, database: false, schema: false, zero: false, docker: false },
    },
    checkpoint: Object.freeze({
      projectAssets: Object.freeze([
        ...(options.withoutLogo === true
          ? []
          : [
              {
                path: "public/logo.png",
                contentId: projectAssetContentIdV1(assetBytes),
                digest: image.digest,
                byteLength: assetBytes.byteLength,
                mimeType: "image/png",
              },
            ]),
        ...publicAssets.map(({ row }) => row),
      ]),
      frozenSources: Object.freeze([]),
    }),
    material: Object.freeze({
      versionId,
      checkpointId: PROJECT_ID,
      files,
      publicationDigest: publicationReader.publicationMaterialDigestOf(
        { versionId, checkpointId: PROJECT_ID },
        publicationReader.descriptorBlocksOf([], files, []),
      ),
    }),
    environmentNames: [],
  });
  const receipt = publication.receipt;
  const artifactDigests = receipt.artifactDigests;
  const generation = seq + 1;
  const token = String((hostAndStyleSequence % 8) + 1).repeat(32);
  const candidateDirectory = `/tmp/project-browser/g-${generation}-${token}`;
  const manifestProjection = Object.freeze({
    adapter: "local-process-v1" as const,
    kind: "local-process-manifest-v3" as const,
    projectRoot: "/tmp/project-browser",
    lease: Object.freeze({
      root: "/tmp/project-browser",
      socketPath: "/tmp/project-browser/lease.sock",
      dev: 1,
      ino: 1,
      ownershipToken: "project-browser-lease",
    }),
    generation,
    publicationRef,
    acceptedVersionId: versionId,
    acceptedHead,
    acceptedRevisionId,
    acceptedRecordId,
    ownedResourceIds: Object.freeze(
      [
        `local-process:${generation}:${token}:process`,
        `local-process:${generation}:${token}:socket`,
        `local-process:${generation}:${token}:temporary`,
      ].sort(),
    ),
    token,
    endpoint: Object.freeze({ host: "127.0.0.1" as const, port: 4100 + hostAndStyleSequence }),
    candidateDirectory,
    payloadPath: `${candidateDirectory}/publication.json`,
    pidPath: `/tmp/project-browser/.host-${token}/process.json`,
    launchOwnerPath: `/tmp/project-browser/.host-${token}/launch-owner.json`,
    resources: Object.freeze({
      applicationProcess: Object.freeze({
        kind: "owned-process" as const,
        resourceId: `local-process:${generation}:${token}:process`,
      }),
      httpSocket: Object.freeze({
        kind: "owned-loopback-socket" as const,
        resourceId: `local-process:${generation}:${token}:socket`,
      }),
      temporaryDirectory: Object.freeze({
        kind: "owned-temporary-directory" as const,
        resourceId: `local-process:${generation}:${token}:temporary`,
      }),
      database: Object.freeze({ kind: "absent" as const }),
      schema: Object.freeze({ kind: "absent" as const }),
      container: Object.freeze({ kind: "absent" as const }),
    }),
  });
  const manifest = Object.freeze({
    ...manifestProjection,
    manifestDigest: canonicalDigest(manifestProjection),
  });
  const record = Object.freeze({
    promotionCursor: Object.freeze({ epoch: "project-epoch", seq }),
    ...(options.publicEnvironment === null
      ? {}
      : { publicEnvironment: Object.freeze({ ...options.publicEnvironment }) }),
    acceptedHead,
    acceptedRevisionId,
    acceptedRecordId,
    checkpointDigest: digest(enc.encode(`checkpoint-${seq}`)),
    publication,
    publicationReceipt: receipt,
    lifecycle: Object.freeze({
      generation,
      manifestDigest: manifest.manifestDigest,
      readinessDigest: digest(enc.encode(`readiness-${seq}`)),
      manifest,
      // The gateway reads no readiness evidence.
      readiness: Object.freeze({}),
    }),
    browserRelease: Object.freeze({
      publicationRef,
      versionId,
      acceptedHead,
      acceptedRevisionId,
      acceptedRecordId,
      clientImageId,
      coldModule: Object.freeze({ url: module.servedPath, hash: module.digest }),
      stylesheetGraph: receipt.stylesheetGraph,
      artifactDigests,
    }),
  }) as unknown as ProjectPromotionRecord;
  const request: ProjectBrowserReopenRequest = Object.freeze({
    promotionCursor: record.promotionCursor,
    release: record.browserRelease,
    lifecycle: Object.freeze({
      generation: record.lifecycle.generation,
      manifestDigest: record.lifecycle.manifestDigest,
      readinessDigest: record.lifecycle.readinessDigest,
    }),
  });
  return {
    record,
    request,
    publication,
    revision,
    stylesheet,
    module,
    excluded,
    image,
    assetBytes,
    clientData,
    clientImageId,
  };
}

function harness(
  values = [fixture(0)],
  browserOrigin = ORIGIN,
  application?: ProjectBrowserApplicationAuthority,
  bindHost?: string,
  emit?: ProjectActivityEmit,
  ssr?: boolean,
  program?: Parameters<typeof createAuthoringGateway>[0]["program"],
  extra: {
    readonly programGeneration?: () => ProjectProgramGenerationPort | undefined;
    readonly programWorkspace?: () => ProgramWorkspacePort | undefined;
    readonly programLifetimes?: () => ProjectProgramLifetimePort | undefined;
    readonly programNames?: Parameters<typeof createAuthoringGateway>[0]["programNames"];
    readonly programQuestions?: Parameters<typeof createAuthoringGateway>[0]["programQuestions"];
    readonly programNameHead?: Parameters<typeof createAuthoringGateway>[0]["programNameHead"];
    readonly programMountContext?: Parameters<
      typeof createAuthoringGateway
    >[0]["programMountContext"];
    readonly mintClientId?: () => `pbc1_${string}`;
    readonly subscribeActivity?: (listener: ProjectActivityEmit) => () => void;
    readonly checkAttachments?: Parameters<typeof createAuthoringGateway>[0]["checkAttachments"];
    readonly programStyles?: () => ProgramStyleServiceV1 | undefined;
    readonly pushInterpretedSuccessor?: boolean;
    readonly currentSelection?: CreateServedReleaseOptionsV1["currentSelection"];
    readonly panel?: ProjectShellPanelLibraryV1;
    readonly auth?: Parameters<typeof createAuthoringGateway>[0]["auth"];
    readonly helm?: Parameters<typeof createAuthoringGateway>[0]["helm"];
    readonly dependencies?: Parameters<typeof createAuthoringGateway>[0]["dependencies"];
    readonly portsWired?: Promise<unknown>;
    /** The authoring event port; a fake posts its program changes here. */
    readonly events?: AuthoringEventPortV1;
    readonly refused?: ProjectBrowserGatewayOptions["refused"];
    readonly acknowledge?: CreateServedReleaseOptionsV1["acknowledge"];
    readonly clock?: ProjectBrowserGatewayOptions["clock"];
    readonly clientGraceMs?: number;
  } = {},
) {
  const events = extra.events ?? createAuthoringEvents(() => undefined);
  // Authoring's retention, as the materializer leases each built release's record; the gateway
  // holds its copy from the events this posts.
  const interpreted = createPostedIssuedRecordRetentionV1((event) => events.post(event));
  const served = createServedRelease({
    ...(extra.currentSelection === undefined ? {} : { currentSelection: extra.currentSelection }),
    ...(extra.subscribeActivity === undefined
      ? {}
      : { subscribeActivity: extra.subscribeActivity }),
    interpreted,
    events,
    ...(extra.acknowledge === undefined ? {} : { acknowledge: extra.acknowledge }),
  });
  // As the runtime does: activity reaches serving after the served release saw it.
  extra.subscribeActivity?.((event) => events.post({ kind: "activity", event }));
  const gateway = createAuthoringGateway({
    events,
    browserOrigin,
    ...(bindHost === undefined ? {} : { bindHost }),
    shell: new ProjectShellAssets(
      {
        javascript: enc.encode("globalThis.__projectShell=true;"),
        stylesheet: enc.encode("[inert]{cursor:progress}"),
        uiStylesheet: enc.encode("[data-helm]{display:block}"),
        graphJavascript: enc.encode("export class Graph {}"),
        highlighterJavascript: enc.encode(
          "export async function highlightCode(){return '<pre>test</pre>'}",
        ),
        sansFontLatin: new Uint8Array([1]),
        sansFontLatinExt: new Uint8Array([2]),
        programRuntimeJavascript: enc.encode(
          "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
        ),
      },
      extra.panel,
    ),
    application:
      application ??
      Object.freeze({
        async forward() {
          return new Response("application-unavailable", { status: 503 });
        },
      }),
    mintClientId: extra.mintClientId ?? (() => `pbc1_${"1".repeat(32)}`),
    ...(emit === undefined ? {} : { emit }),
    ...(ssr === undefined ? {} : { ssr }),
    ...(program === undefined ? {} : { program }),
    ...(extra.programGeneration === undefined
      ? {}
      : { programGeneration: extra.programGeneration }),
    ...(extra.programWorkspace === undefined ? {} : { programWorkspace: extra.programWorkspace }),
    ...(extra.programLifetimes === undefined ? {} : { programLifetimes: extra.programLifetimes }),
    ...(extra.programNames === undefined ? {} : { programNames: extra.programNames }),
    ...(extra.programQuestions === undefined ? {} : { programQuestions: extra.programQuestions }),
    ...(extra.programNameHead === undefined ? {} : { programNameHead: extra.programNameHead }),
    ...(extra.programMountContext === undefined
      ? {}
      : { programMountContext: extra.programMountContext }),
    ...(extra.checkAttachments === undefined ? {} : { checkAttachments: extra.checkAttachments }),
    ...(extra.programStyles === undefined ? {} : { programStyles: extra.programStyles }),
    ...(extra.pushInterpretedSuccessor === undefined
      ? {}
      : { pushInterpretedSuccessor: extra.pushInterpretedSuccessor }),
    ...(extra.auth === undefined ? {} : { auth: extra.auth }),
    ...(extra.helm === undefined ? {} : { helm: extra.helm }),
    ...(extra.dependencies === undefined ? {} : { dependencies: extra.dependencies }),
    ...(extra.portsWired === undefined ? {} : { portsWired: extra.portsWired }),
    ...(extra.refused === undefined ? {} : { refused: extra.refused }),
    ...(extra.clock === undefined ? {} : { clock: extra.clock }),
    ...(extra.clientGraceMs === undefined ? {} : { clientGraceMs: extra.clientGraceMs }),
  });
  return { gateway, served, events, interpreted };
}

async function bootstrap(
  gateway: ReturnType<typeof harness>["gateway"],
): Promise<ProjectBrowserBootstrapV1> {
  const response = await gateway.handle(browserRequest("/"));
  const html = await response.text();
  const payload = /data-project-bootstrap>([^<]+)<\/script>/.exec(html)?.[1];
  if (payload === undefined) throw new Error("bootstrap fixture missing");
  return JSON.parse(payload) as ProjectBrowserBootstrapV1;
}

function shellIdentityOf(html: string): string {
  const identity = /<meta name="host-project-shell" content="([^"]+)">/.exec(html)?.[1];
  if (identity === undefined) throw new Error("shell identity missing");
  return identity;
}

function browserRequest(path: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set("host", new URL(ORIGIN).host);
  return new Request(`${ORIGIN}${path}`, { ...init, headers });
}

function clientRequest(path: string, clientId: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set("host", new URL(ORIGIN).host);
  headers.set(PROJECT_BROWSER_CLIENT_HEADER, clientId);
  return new Request(`${ORIGIN}${path}`, { ...init, headers });
}

function releaseHeaders(release: ProjectBrowserReleaseV1): Record<string, string> {
  return {
    [PROJECT_BROWSER_PROJECT_HEADER]: release.projectId,
    [PROJECT_BROWSER_VERSION_HEADER]: release.versionId,
    [PROJECT_BROWSER_PUBLICATION_HEADER]: release.publicationRef,
    [PROJECT_BROWSER_REVISION_HEADER]: release.revision.digest,
    [PROJECT_BROWSER_STYLESHEET_HEADER]: release.stylesheet.digest,
  };
}

async function activeHarness(value = fixture(0), application?: ProjectBrowserApplicationAuthority) {
  const listeners = new Set<ProjectActivityEmit>();
  /** Activity the gateway observes, as the delivery owner emits it. */
  const activity = (event: ProjectActivityEventV1): void => {
    for (const listener of listeners) listener(event);
  };
  const live = {
    ...harness([value], ORIGIN, application, undefined, undefined, undefined, undefined, {
      subscribeActivity: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    }),
    activity,
  };
  await expect(live.served.reopen(value.request, { record: value.record })).resolves.toEqual({
    kind: "reopened",
    request: value.request,
  });
  const browser = await bootstrap(live.gateway);
  const snapshotResponse = await live.gateway.handle(
    clientRequest("/__karst/project/snapshot", browser.browserClientId),
  );
  const snapshot = (await snapshotResponse.json()) as {
    release: ProjectBrowserReleaseV1;
    cursor: { epoch: string; seq: number };
  };
  return { ...live, value, browser, snapshot, snapshotResponse };
}

describe("authoring event port and the served release on it", () => {
  it("delivers a post made during delivery after the current event, to every listener in one order, until it unsubscribes", () => {
    const events = createAuthoringEvents(() => undefined);
    const seen: string[] = [];
    const name = (event: AuthoringEventV1) =>
      event.kind === "served" ? `served:${event.update.kind}` : event.kind;
    events.subscribe((event) => {
      seen.push(`a ${name(event)}`);
      if (event.kind === "served") events.post({ kind: "history-changed" });
    });
    const stopB = events.subscribe((event) => seen.push(`b ${name(event)}`));
    events.post({ kind: "served", update: { kind: "reset" } });
    expect(seen).toEqual([
      "a served:reset",
      "b served:reset",
      "a history-changed",
      "b history-changed",
    ]);
    stopB();
    seen.length = 0;
    events.post({ kind: "history-changed" });
    expect(seen).toEqual(["a history-changed"]);
  });

  it("fails no post: every listener error is reported, a served event's included (G2)", () => {
    const reported: string[] = [];
    const events = createAuthoringEvents((error, event) =>
      reported.push(`${event.kind}: ${(error as Error).message}`),
    );
    const heard: string[] = [];
    events.subscribe((event) => {
      if (event.kind === "served") {
        events.post({ kind: "history-changed" });
        throw new Error("served listener failed");
      }
      throw new Error(`${event.kind} listener failed`);
    });
    events.subscribe((event) => {
      heard.push(event.kind);
      if (event.kind === "served") throw new Error("second served listener failed");
    });
    expect(() =>
      events.post({ kind: "activity", event: { kind: "agent-editing", editing: true } }),
    ).not.toThrow();
    // A message's listener error never reaches its sender; each is reported in delivery order.
    expect(() => events.post({ kind: "served", update: { kind: "reset" } })).not.toThrow();
    expect(heard).toEqual(["activity", "served", "history-changed"]);
    expect(reported).toEqual([
      "activity: activity listener failed",
      "served: served listener failed",
      "served: second served listener failed",
      "history-changed: history-changed listener failed",
    ]);
  });

  it("refuses a reopen made during a delivery: its broadcast would follow the queued release", async () => {
    const value = fixture(0);
    const events = createAuthoringEvents(() => undefined);
    const served = createServedRelease({ events });
    let reopened: Promise<unknown> | undefined;
    events.subscribe((event) => {
      if (event.kind === "history-changed")
        reopened = served.reopen(value.request, { record: value.record });
    });
    events.post({ kind: "history-changed" });
    await expect(reopened).rejects.toThrow(/during an authoring event delivery/u);
    expect(served.activeRecord).toBeNull();
  });

  it("settles the broadcast when a subscriber throws on the promotion, and reports the error", async () => {
    const value = fixture(0);
    const reported: unknown[] = [];
    const events = createAuthoringEvents((error) => reported.push(error));
    const served = createServedRelease({ events });
    events.subscribe(() => {
      throw new Error("subscriber failed");
    });
    const settled: string[] = [];
    await expect(
      served.reopen(value.request, {
        record: value.record,
        beforeBroadcast: () => settled.push("before"),
        onBroadcast: () => settled.push("broadcast"),
      }),
    ).resolves.toMatchObject({ kind: "reopened" });
    expect(reported).toEqual([new Error("subscriber failed")]);
    expect(settled).toEqual(["before", "broadcast"]);
    expect(served.activeRecord).toBe(value.record);
  });

  it("replays the delivery hold to a subscriber, and refuses one that joins after a promotion", async () => {
    const value = fixture(0);
    let emit: ProjectActivityEmit = () => undefined;
    const events = createAuthoringEvents(() => undefined);
    const served = createServedRelease({
      subscribeActivity: (listener) => {
        emit = listener;
        return () => undefined;
      },
      events,
    });
    emit({
      kind: "delivery-held",
      acceptedRecordId: "record",
      stage: "serving-ready",
      diagnostic: { code: "KST_PROJECT_HOST_OPERATION_FAILED", fault: "system", message: "held" },
    } as unknown as ProjectActivityEventV1);
    const seen: string[] = [];
    events.subscribe((event) =>
      seen.push(event.kind === "served" ? event.update.kind : event.kind),
    );
    expect(seen).toEqual(["held"]);
    await served.reopen(value.request, { record: value.record });
    expect(() => events.subscribe(() => undefined)).toThrow(/after its state changed/u);
  });

  it("posts a save's follow with its own accepted revision's promotion only, one at a time, its focus left out over the bound", async () => {
    const values = [0, 1, 2, 3].map((seq) => fixture(seq));
    const events = createAuthoringEvents(() => undefined);
    const served = createServedRelease({ events });
    const follows: unknown[] = [];
    events.subscribe((event) => {
      if (event.kind === "served" && event.update.kind === "promoted")
        follows.push(event.update.follow);
    });
    const call = (digit: string) => `ati1_b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
    const focus = { kind: "route", address: "/team", path: "src/routes/team.tsx" } as const;
    const revision = (at: number) => values[at]!.record.acceptedRevisionId;
    // Another revision's follow is not this promotion's.
    served.follow(revision(1), { callId: call("a"), focus });
    await served.reopen(values[0]!.request, { record: values[0]!.record });
    // The newest follow replaces the one held.
    served.follow(revision(2), { callId: call("b"), focus });
    await served.reopen(values[1]!.request, { record: values[1]!.record });
    await served.reopen(values[2]!.request, { record: values[2]!.record });
    // A focus over the bound is left out; the call is still named.
    const path = `src/${"x".repeat(PREVIEW_FOCUS_MAX_BYTES)}.tsx`;
    served.follow(revision(3), { callId: call("c"), focus: { ...focus, path } });
    await served.reopen(values[3]!.request, { record: values[3]!.record });
    expect(follows).toEqual([
      undefined,
      undefined,
      { callId: call("b"), focus },
      { callId: call("c") },
    ]);
  });
});

describe("served state crossing to the gateway as data (B3f)", () => {
  /** A file's bytes as authoring built them. */
  const builtBytes = (file: ProjectPublishedFile): Uint8Array =>
    file.encoding === "base64"
      ? new Uint8Array(Buffer.from(file.content, "base64"))
      : enc.encode(file.content);

  it("serves every published path from the publication it re-owned, with authoring's bytes", async () => {
    const value = fixture(0, false, {
      publicAssets: [{ path: "public/notes.txt", mimeType: "text/plain" }],
    });
    const live = await activeHarness(value);
    // Serving owns its own copy, merged from the posted delta; it equals the built one.
    expect(live.gateway.activeRecord?.publication).not.toBe(value.publication);
    expect(live.gateway.activeRecord?.publication).toEqual(value.publication);
    const servedPaths: string[] = [];
    for (const file of value.publication.material.files) {
      const response = await live.gateway.handle(
        clientRequest(file.servedPath, live.browser.browserClientId, {
          headers: releaseHeaders(live.snapshot.release),
        }),
      );
      if (response.status !== 200) continue;
      servedPaths.push(file.servedPath);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(builtBytes(file));
    }
    expect(servedPaths).toEqual(
      expect.arrayContaining([
        value.revision.servedPath,
        value.stylesheet.servedPath,
        value.module.servedPath,
        value.image.servedPath,
        "/notes.txt",
      ]),
    );
  });

  it("keeps its release and holds delivery when a promotion's delta is refused, then serves the next one sent whole (G2)", async () => {
    const [first, second, third] = [fixture(0), fixture(1), fixture(2)];
    const port = createAuthoringEvents(() => undefined);
    let tamper = false;
    const posted: PostedPublicationV1[] = [];
    // The gateway hears each event as a message: cloned; a tampered delta drops a row.
    const crossing: AuthoringEventPortV1 = Object.freeze({
      post: port.post,
      get delivering() {
        return port.delivering;
      },
      initially: port.initially,
      subscribe: (listener: (event: AuthoringEventV1) => void) =>
        port.subscribe((event) => {
          const crossed = structuredClone(event);
          if (crossed.kind !== "served" || crossed.update.kind !== "promoted")
            return listener(crossed);
          const update = crossed.update;
          // These promotions are not staged: each posts its publication.
          const publication = update.publication as PostedPublicationV1;
          posted.push(publication);
          const material = publication.material;
          listener(
            tamper
              ? {
                  ...crossed,
                  update: {
                    ...update,
                    publication: {
                      ...update.publication,
                      material: { ...material, put: material.put.slice(1) },
                    },
                  },
                }
              : crossed,
          );
        }),
    });
    const refusals: ServedRefusalV1[] = [];
    const holds: unknown[] = [];
    const live: ReturnType<typeof harness> = harness(
      [first, second, third],
      ORIGIN,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        events: crossing,
        // As the runtime answers serving's post.
        refused: (refusal) => {
          refusals.push(refusal);
          if (refusal.cursor === null) live.interpreted.reset();
          else live.served.refused(refusal);
        },
      },
    );
    port.subscribe((event) => {
      if (event.kind === "served" && event.update.kind === "held") holds.push(event.update.body);
    });
    const snapshotRelease = async () => {
      const browser = await bootstrap(live.gateway);
      const response = await live.gateway.handle(
        clientRequest("/__karst/project/snapshot", browser.browserClientId),
      );
      return ((await response.json()) as { release: ProjectBrowserReleaseV1 }).release;
    };
    await live.served.reopen(first.request, { record: first.record });
    const firstRelease = await snapshotRelease();

    tamper = true;
    // Authoring's post never fails: the refusal comes back as data, and the reopen is held.
    const broadcast: string[] = [];
    await expect(
      live.served.reopen(second.request, {
        record: second.record,
        onBroadcast: () => broadcast.push("second"),
      }),
    ).rejects.toMatchObject({
      code: "KST_PUBLICATION_HELD",
      repair: { params: { reason: "crossing-mismatch" } },
    });
    expect(broadcast).toEqual([]);
    tamper = false;
    expect(refusals).toEqual([
      {
        cursor: second.record.promotionCursor,
        diagnostic: expect.objectContaining({
          code: "KST_PUBLICATION_HELD",
          repair: {
            id: "retain-prior-project-application",
            params: { reason: "crossing-mismatch" },
          },
        }),
      },
    ]);
    // Serving kept the old release, and so does authoring's served release; delivery is held,
    // and no preview runs meanwhile.
    expect(live.gateway.activeRecord).toEqual(first.record);
    expect(live.served.activeRecord).toBe(first.record);
    expect(await snapshotRelease()).toEqual(firstRelease);
    expect(holds).toEqual([
      expect.objectContaining({
        stage: "promotion-pending",
        diagnostic: expect.objectContaining({ code: "KST_PUBLICATION_HELD" }),
      }),
    ]);
    expect(
      live.served.previewServable({
        head: second.record.acceptedHead,
        accepted: {
          acceptedRevisionId: second.record.acceptedRevisionId,
          acceptedRecordId: second.record.acceptedRecordId,
        },
      } as unknown as Parameters<typeof live.served.previewServable>[0]),
    ).toBeUndefined();

    // The next promotion crosses whole and is served; the hold ends with it.
    await live.served.reopen(third.request, { record: third.record });
    const whole = posted.at(-1)!.material;
    expect([whole.removed, whole.put.length]).toEqual([[], whole.total]);
    expect(whole.put.every((row) => row.content !== undefined)).toBe(true);
    expect(live.gateway.activeRecord).toEqual(third.record);
    expect(await snapshotRelease()).toMatchObject({
      versionId: third.record.browserRelease.versionId,
    });
    expect(refusals).toHaveLength(1);
  });

  it("across a channel, a promotion's reopen awaits serving's ack, so a refusal arriving after its post still holds it (G13)", async () => {
    const [first, second] = [fixture(0), fixture(1)];
    const port = createAuthoringEvents(() => undefined);
    let tamper = false;
    // Serving hears each event a task later, as a message; a tampered delta drops a row.
    const crossing: AuthoringEventPortV1 = Object.freeze({
      post: port.post,
      get delivering() {
        return port.delivering;
      },
      initially: port.initially,
      subscribe: (listener: (event: AuthoringEventV1) => void) =>
        port.subscribe((event) => {
          const crossed = structuredClone(event);
          if (crossed.kind === "served" && crossed.update.kind === "promoted" && tamper) {
            const material = (crossed.update.publication as PostedPublicationV1).material;
            Object.assign(crossed.update.publication, {
              material: { ...material, put: material.put.slice(1) },
            });
          }
          setTimeout(() => listener(crossed), 0);
        }),
    });
    const order: string[] = [];
    const live: ReturnType<typeof harness> = harness(
      [first, second],
      ORIGIN,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        events: crossing,
        refused: (refusal) => {
          order.push("refused");
          live.served.refused(refusal);
        },
        // Serving's answer follows every event before it.
        acknowledge: () =>
          new Promise<void>((resolve) =>
            setTimeout(() => {
              order.push("ack");
              resolve();
            }, 0),
          ),
      },
    );
    await live.served.reopen(first.request, { record: first.record });
    expect(live.gateway.activeRecord).toEqual(first.record);
    order.length = 0;
    tamper = true;
    await expect(
      live.served.reopen(second.request, {
        record: second.record,
        onBroadcast: () => order.push("broadcast"),
      }),
    ).rejects.toMatchObject({ code: "KST_PUBLICATION_HELD" });
    expect(order).toEqual(["refused", "ack"]);
    expect(live.served.activeRecord).toBe(first.record);
  });

  it("serves the next promotion after an issued-record refusal: the publication codec is not reset", async () => {
    const [first, second] = [fixture(0), fixture(1)];
    const refusals: ServedRefusalV1[] = [];
    const posted: PostedPublicationV1[] = [];
    const live: ReturnType<typeof harness> = harness(
      [first, second],
      ORIGIN,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        refused: (refusal) => {
          refusals.push(refusal);
          if (refusal.cursor === null) live.interpreted.reset();
          else live.served.refused(refusal);
        },
      },
    );
    live.events.subscribe((event) => {
      if (event.kind === "served" && event.update.kind === "promoted")
        posted.push(event.update.publication as PostedPublicationV1);
    });
    await live.served.reopen(first.request, { record: first.record });
    // A record serving does not hold crosses as its id: serving refuses it.
    live.events.post({ kind: "issued-record", record: { id: `b3:${"f".repeat(32)}` as never } });
    expect(refusals).toEqual([
      { cursor: null, diagnostic: expect.objectContaining({ code: "KST_PUBLICATION_HELD" }) },
    ]);
    await live.served.reopen(second.request, { record: second.record });
    expect(refusals).toHaveLength(1);
    expect(live.gateway.activeRecord).toEqual(second.record);
    // The publication still crossed as a delta against the last list.
    expect(posted.at(-1)!.material.put.length).toBeLessThan(posted.at(-1)!.material.total);
  });
});

describe("project browser gateway and promotion fence", () => {
  it.each([
    "/_server/data/sha256%3Amanaged-action?trace=exact",
    "/_server/query-refresh",
    "/storage",
    "/storage/unknown-endpoint",
  ])("forwards %s with anonymous application identity", async (path) => {
    const value = fixture(0);
    let forwarded: Request | undefined;
    const authority = createLocalProcessProjectBrowserApplicationAuthority({
      fetch: async (input, init) => {
        forwarded = new Request(input, init);
        return Response.json({ saved: true });
      },
    });
    const response = await authority.forward(
      value.record,
      new Request(`${ORIGIN}${path}`, {
        method: "POST",
        headers: {
          authorization: "Bearer browser-supplied",
          "content-type": "application/json",
          host: new URL(ORIGIN).host,
          origin: ORIGIN,
          referer: `${ORIGIN}/tasks?view=open`,
          [PROJECT_BROWSER_CLIENT_HEADER]: `pbc1_${"1".repeat(32)}`,
          [PROJECT_BROWSER_VERSION_HEADER]: value.record.browserRelease.versionId,
          [PROJECT_BROWSER_PUBLICATION_HEADER]: value.record.browserRelease.publicationRef,
          [UI_COVERAGE_CONTINUATION_HEADER]: "browser-forged",
          [UI_COVERAGE_CREDENTIAL_HEADER]: "browser-forged",
        },
        body: "[]",
      }),
    );

    expect(response.status).toBe(200);
    expect(forwarded).toBeDefined();
    const downstream = forwarded!;
    const applicationOrigin = `http://127.0.0.1:${4100}`;
    expect(downstream.url).toBe(`${applicationOrigin}${path}`);
    expect(await downstream.text()).toBe("[]");
    expect(downstream.headers.get("authorization")).toBeNull();
    expect(downstream.headers.get("origin")).toBe(applicationOrigin);
    // The host matches the page route from the Referer path (BUG-020).
    expect(downstream.headers.get("referer")).toBe(`${applicationOrigin}/tasks?view=open`);
    expect(downstream.headers.get(PROJECT_BROWSER_CLIENT_HEADER)).toBeNull();
    expect(downstream.headers.get(PROJECT_BROWSER_VERSION_HEADER)).toBeNull();
    expect(downstream.headers.get(UI_COVERAGE_CONTINUATION_HEADER)).toBeNull();
    expect(downstream.headers.get(UI_COVERAGE_CREDENTIAL_HEADER)).toBeNull();
    // The host names the public origin to the request event, as it does to an HTTP entry.
    expect(downstream.headers.get(HTTP_ENTRY_PUBLIC_ORIGIN_HEADER)).toBe(ORIGIN);
    expect(downstream.headers.get(HTTP_ENTRY_PUBLIC_ORIGIN_CREDENTIAL_HEADER)).toBe(
      httpEntryPublicOriginCredentialV1("1".repeat(32), ORIGIN),
    );
    await authority.forward(
      value.record,
      new Request(`${ORIGIN}/_server/data/sha256%3Amanaged-action`, {
        method: "POST",
        body: "[]",
        headers: {
          [UI_COVERAGE_CONTINUATION_HEADER]: "browser-forged",
          [UI_COVERAGE_CREDENTIAL_HEADER]: "browser-forged",
        },
      }),
      undefined,
      { revision: 1, mountId: `udm1_${"a".repeat(32)}` },
    );
    expect(
      decodeUiCoverageContinuationV1(forwarded!.headers.get(UI_COVERAGE_CONTINUATION_HEADER)),
    ).toEqual({ revision: 1, mountId: `udm1_${"a".repeat(32)}` });
    expect(forwarded!.headers.get(UI_COVERAGE_CREDENTIAL_HEADER)).toBe(
      uiCoverageCredentialV1("1".repeat(32), `udm1_${"a".repeat(32)}`),
    );
    // The partial preview mark is the gateway's or the page's own: either only takes authority
    // away. Another value is dropped.
    for (const [sent, partialPreview, expected] of [
      ["browser-forged", false, null],
      ["browser-forged", true, "1"],
      ["1", false, "1"],
      [null, false, null],
    ] as const) {
      await authority.forward(
        value.record,
        new Request(`${ORIGIN}/_server/data/sha256%3Amanaged-action`, {
          method: "POST",
          body: "[]",
          headers: sent === null ? {} : { [PARTIAL_PREVIEW_HEADER]: sent },
        }),
        undefined,
        undefined,
        undefined,
        partialPreview,
      );
      expect(forwarded!.headers.get(PARTIAL_PREVIEW_HEADER)).toBe(expected);
    }
  });

  it.each(["Grant", "grant"])(
    "forwards %s authority without forwarding a tenant bearer",
    async (scheme) => {
      let downstream: Request | undefined;
      const authority = createLocalProcessProjectBrowserApplicationAuthority({
        fetch: async (input, init) => {
          downstream = new Request(input, init);
          return new Response(null);
        },
      });
      await authority.forward(
        fixture(0).record,
        new Request(`${ORIGIN}/storage/${"a".repeat(64)}`, {
          headers: { authorization: `${scheme} upload-grant` },
        }),
      );
      expect(downstream!.headers.get("authorization")).toBeNull();
      expect(downstream!.headers.get("x-karst-grant")).toBe("upload-grant");
    },
  );

  it("does not forward a Referer from another origin", async () => {
    const value = fixture(0);
    let forwarded: Request | undefined;
    const authority = createLocalProcessProjectBrowserApplicationAuthority({
      fetch: async (input, init) => {
        forwarded = new Request(input, init);
        return Response.json({ saved: true });
      },
    });
    await authority.forward(
      value.record,
      new Request(`${ORIGIN}/_server/query-refresh`, {
        method: "POST",
        headers: { "content-type": "application/json", referer: "http://example.test/tasks" },
        body: "[]",
      }),
    );
    expect(forwarded!.headers.get("referer")).toBeNull();
  });

  it("serves only the neutral non-cacheable bootstrap and content-addressed shell while waiting", async () => {
    const value = fixture(0);
    const { gateway } = harness([value]);
    const response = await gateway.handle(browserRequest("/"));
    const html = await response.text();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(html).toContain("/__karst/project/shell/");
    expect(html).not.toContain("/__karst/author/");
    expect((await gateway.handle(browserRequest(value.module.servedPath))).status).toBe(503);
    expect((await gateway.handle(new Request(`${ORIGIN}/`))).status).toBe(403);
    expect(
      (await gateway.handle(new Request(`${ORIGIN}/`, { headers: { host: "127.0.0.1:9000" } })))
        .status,
    ).toBe(403);
    expect(
      (await gateway.handle(browserRequest("/", { headers: { origin: "http://example.test" } })))
        .status,
    ).toBe(403);
  });

  it("serves the shell's Helm modules immutably before any release and names them in the document", async () => {
    const entry = `/m/b3-${"1".repeat(32)}.js`;
    const base = `/m/b3-${"2".repeat(32)}.js`;
    const bytes = new Map([
      [entry, enc.encode("export function mountHelmChrome(){}")],
      [base, enc.encode("export{}")],
    ]);
    const { gateway } = harness(
      [fixture(0)],
      ORIGIN,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { panel: { entry, base, preloads: [base, entry], modules: bytes } },
    );
    const html = await (await gateway.handle(browserRequest("/"))).text();
    expect(html).toContain(`<link rel="modulepreload" href="${entry}">`);
    expect(html).toContain(`data-helm-module="${entry}"`);
    const module = await gateway.handle(browserRequest(entry));
    expect(module.status).toBe(200);
    expect(module.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(module.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(await module.text()).toBe("export function mountHelmChrome(){}");
    expect((await gateway.handle(browserRequest(entry, { method: "POST" }))).status).toBe(405);
    expect((await gateway.handle(browserRequest(`/m/b3-${"3".repeat(32)}.js`))).status).toBe(503);
  });

  it("serves the shell's DM Sans faces as immutable font/woff2 with no charset", async () => {
    const { gateway } = harness();
    const html = await (await gateway.handle(browserRequest("/"))).text();
    const preload =
      /<link rel="preload" href="([^"]+)" as="font" type="font\/woff2" crossorigin>/u.exec(
        html,
      )?.[1];
    expect(preload).toMatch(/^\/__karst\/project\/shell\/font\/b3:/u);
    const font = await gateway.handle(browserRequest(preload!));
    expect(font.status).toBe(200);
    expect(font.headers.get("content-type")).toBe("font/woff2");
    expect(font.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(new Uint8Array(await font.arrayBuffer())).toEqual(new Uint8Array([1]));
    // The stylesheet beside it keeps its charset.
    const stylesheet =
      /<link rel="stylesheet" href="(\/__karst\/project\/shell\/stylesheet\/[^"]+)">/u.exec(
        html,
      )?.[1];
    expect((await gateway.handle(browserRequest(stylesheet!))).headers.get("content-type")).toBe(
      "text/css; charset=utf-8",
    );
  });

  /**
   * Authoring stopped for `reason`, as serving's end of the boundary posts the hold: KST_AUTHORING_STOPPED_NOT_RESTARTED when
   * nothing restarts it (`crash-loop`), KST_AUTHORING_STOPPED otherwise.
   */
  const authoringStoppedHold = (reason: string) => {
    const code =
      reason === "crash-loop" ? "KST_AUTHORING_STOPPED_NOT_RESTARTED" : "KST_AUTHORING_STOPPED";
    return projectBrowserBootHoldV1("lifecycle-pending", {
      code,
      fault: "system",
      message: `${code}: authoring stopped (${reason})`,
      repair: {
        id: reason === "crash-loop" ? "restart-service" : "retry-after",
        params: { reason },
      },
    });
  };
  /** An open event stream's next event, or undefined once it ended. */
  const streamEvents = (response: Response) => {
    expect(response.status).toBe(200);
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffered = "";
    return async (): Promise<{ id: string; event: string; data: unknown } | undefined> => {
      for (;;) {
        const end = buffered.indexOf("\n\n");
        if (end >= 0) {
          const fields = new Map(
            buffered
              .slice(0, end)
              .split("\n")
              .map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 2)]),
          );
          buffered = buffered.slice(end + 2);
          return {
            id: fields.get("id")!,
            event: fields.get("event")!,
            data: JSON.parse(fields.get("data")!) as unknown,
          };
        }
        const read = await reader.read();
        if (read.done) return undefined;
        buffered += read.value;
      }
    };
  };

  it("pushes an authoring-stopped hold to a stream opened before any release and keeps it open; a later open answers the hold", async () => {
    const { gateway, events } = harness();
    const browser = await bootstrap(gateway);
    const open = () =>
      gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.events, browser.browserClientId, {
          headers: { accept: "text/event-stream" },
        }),
      );
    const next = streamEvents(await open());
    for (const reason of ["stopped", "restarting"]) {
      const body = authoringStoppedHold(reason);
      events.post({ kind: "served", update: { kind: "held", body } });
      // The second hold reaching the same stream shows the first left it open.
      expect(await next()).toEqual({ id: "pbe1.shell.0", event: "hold", data: body });
    }
    const later = await open();
    expect(later.status).toBe(503);
    expect(ownProjectBrowserBootHoldV1(await later.json())).toEqual(
      authoringStoppedHold("restarting"),
    );
  });

  it("keeps a served release's open stream open under a crash-loop hold", async () => {
    const { gateway, events, browser, snapshot } = await activeHarness();
    const next = streamEvents(
      await gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.events, browser.browserClientId, {
          headers: { accept: "text/event-stream" },
        }),
      ),
    );
    expect(await next()).toMatchObject({ event: "release" });
    const body = authoringStoppedHold("crash-loop");
    const position = `pbe1.${snapshot.cursor.epoch}.${String(snapshot.cursor.seq)}`;
    for (let round = 0; round < 2; round += 1) {
      events.post({ kind: "served", update: { kind: "held", body } });
      expect(await next()).toEqual({ id: position, event: "hold", data: body });
    }
  });

  it("answers waiting routes with the coded boot hold until delivery progresses or a release activates", async () => {
    const value = fixture(0);
    const listeners = new Set<ProjectActivityEmit>();
    const emit = (event: ProjectActivityEventV1): void => {
      for (const listener of listeners) listener(event);
    };
    const { gateway, served } = harness(
      [value],
      ORIGIN,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        subscribeActivity: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    );
    let browser = await bootstrap(gateway);
    const events = (): Promise<Response> =>
      gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.events, browser.browserClientId, {
          headers: { accept: "text/event-stream" },
        }),
      );
    const snapshot = (): Promise<Response> =>
      gateway.handle(clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, browser.browserClientId));
    const plainWaiting = async (response: Response): Promise<void> => {
      expect(response.status).toBe(503);
      expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(await response.text()).toBe("project-waiting");
    };
    const identity = shellIdentityOf(await (await gateway.handle(browserRequest("/"))).text());
    // Before any publication the events stream opens, so a shell swap reaches the page.
    const openWithoutPublication = async (response: Response): Promise<void> => {
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/event-stream");
      expect(response.headers.get(PROJECT_SHELL_IDENTITY_HEADER)).toBe(identity);
      expect(response.headers.get(PROJECT_BROWSER_VERSION_HEADER)).toBeNull();
      await response.body!.cancel();
    };
    const coded = async (response: Response) => {
      expect(response.status).toBe(503);
      expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
      return ownProjectBrowserBootHoldV1(await response.json());
    };
    await openWithoutPublication(await events());
    await plainWaiting(await snapshot());

    emit({
      kind: "delivery-held",
      revision: 2,
      acceptedRecordId: "aprr3_b3:held",
      stage: "lifecycle-pending",
      diagnostic: {
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
        fault: "system",
        message: "candidate predecessor is missing",
        repair: {
          id: "report-system-fault",
          params: { component: "local-process", nested: { dropped: true } },
        },
      },
    });
    const hold = {
      revision: 2,
      kind: "boot-held",
      stage: "lifecycle-pending",
      diagnostic: {
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
        fault: "system",
        message: "candidate predecessor is missing",
        repair: { id: "report-system-fault", params: { component: "local-process" } },
      },
    };
    const heldEvents = await events();
    expect(heldEvents.headers.get(PROJECT_SHELL_IDENTITY_HEADER)).toBe(identity);
    expect(await coded(heldEvents)).toEqual(hold);
    expect(await coded(await snapshot())).toEqual(hold);
    expect(await coded(await gateway.handle(browserRequest(value.module.servedPath)))).toEqual(
      hold,
    );
    // A startup serving hold never replaces the delivery hold, which names the exact stage.
    served.observeServingHeld([
      {
        code: "KST_PUBLICATION_HELD",
        fault: "system",
        message: "serving held",
      },
    ]);
    expect((await coded(await events())).stage).toBe("lifecycle-pending");

    // Another record's progress leaves the hold; a new delivery attempt ends it.
    emit({
      kind: "delivery-step",
      revision: 1,
      acceptedRecordId: "aprr3_b3:other",
      step: "published",
      elapsedMs: 1,
    });
    expect((await coded(await events())).diagnostic.code).toBe(
      "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
    );
    emit({
      kind: "delivery-started",
      revision: 3,
      acceptedRecordId: "aprr3_b3:next",
      acceptedRevisionId: `apr2_b3:${"0".repeat(32)}`,
      shortLength: 7,
    });
    await openWithoutPublication(await events());

    // A user-fault hold without a delivery stage record is coded too; activation ends it.
    served.observeServingHeld([
      {
        code: "KST_HISTORY_TARGET_NOT_ACTIVATABLE",
        fault: "user",
        message: "choose a history target",
        repair: { id: "choose-history-target", params: { reason: "activation-failed" } },
      },
    ]);
    expect(await coded(await snapshot())).toMatchObject({
      stage: "serving-ready",
      diagnostic: {
        code: "KST_HISTORY_TARGET_NOT_ACTIVATABLE",
        fault: "user",
        repair: { id: "choose-history-target" },
      },
    });
    await served.reopen(value.request, { record: value.record });
    expect((await snapshot()).status).toBe(200);
    served.reset();
    browser = await bootstrap(gateway);
    await plainWaiting(await snapshot());

    // A hold of an edit while a release is served keeps serving that release.
    await served.reopen(value.request, { record: value.record });
    emit({
      kind: "delivery-held",
      revision: 4,
      acceptedRecordId: "aprr3_b3:edit",
      stage: "promotion-pending",
      diagnostic: { code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN", message: "held edit" },
    });
    expect((await snapshot()).status).toBe(200);
  });

  it("a startup serving hold carries the rows beneath its first, bounded, and follows each later startup hold", async () => {
    const value = fixture(0);
    const { gateway, served } = harness([value]);
    const browser = await bootstrap(gateway);
    const snapshot = (): Promise<Response> =>
      gateway.handle(clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, browser.browserClientId));
    const coded = async (response: Response) => {
      expect(response.status).toBe(503);
      return ownProjectBrowserBootHoldV1(await response.json());
    };
    const hold = {
      code: "KST_STARTUP_UPGRADE_HELD",
      fault: "user" as const,
      message: "A start is held.",
      repair: {
        id: "repair-held-source",
        params: { reason: "installed-dependencies", sourceMode: "history" },
      },
    };
    const typeError = (index: number, message = `Type error ${String(index)}.`) => ({
      code: "KST_TYPE_ERROR",
      fault: "user" as const,
      message,
      repair: { id: "fix-type-error", params: { tsCode: 2305 } },
    });
    served.observeServingHeld([hold, typeError(1)], { replaceable: true });
    expect(await coded(await snapshot())).toEqual({
      revision: 2,
      kind: "boot-held",
      stage: "serving-ready",
      diagnostic: hold,
      causes: [typeError(1)],
    });
    // The hold's rows changed (a still-refused folder save, a dependency change): the page reads
    // the new ones.
    served.observeServingHeld([hold, typeError(2), typeError(3)], { replaceable: true });
    expect((await coded(await snapshot())).causes).toEqual([typeError(2), typeError(3)]);
    // At most seven rows beneath it, and only those that fit the body's byte bound.
    served.observeServingHeld(
      [hold, ...Array.from({ length: 12 }, (_, index) => typeError(index))],
      { replaceable: true },
    );
    expect((await coded(await snapshot())).causes).toHaveLength(7);
    served.observeServingHeld(
      [hold, ...Array.from({ length: 7 }, (_, index) => typeError(index, "é".repeat(2_000)))],
      { replaceable: true },
    );
    const bounded = await coded(await snapshot());
    expect(bounded.causes!.length).toBeGreaterThan(0);
    expect(bounded.causes!.length).toBeLessThan(7);
    expect(new TextEncoder().encode(JSON.stringify(bounded)).byteLength).toBeLessThanOrEqual(
      16 * 1024,
    );
    // A hold with no rows beneath it carries none.
    served.observeServingHeld([hold], { replaceable: true });
    expect(await coded(await snapshot())).not.toHaveProperty("causes");
    // The repaired head's promotion ends it.
    await served.reopen(value.request, { record: value.record });
    expect((await snapshot()).status).toBe(200);
  });

  it("a held start's rows never replace another startup serving hold", async () => {
    const value = fixture(0);
    const { gateway, served } = harness([value]);
    const browser = await bootstrap(gateway);
    const snapshot = (): Promise<Response> =>
      gateway.handle(clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, browser.browserClientId));
    // Promotion recovery's system fault holds first; readiness's held start comes later.
    const promotion = {
      code: "KST_PROMOTION_STATE_FAILED",
      fault: "system" as const,
      message: "Promotion recovery failed.",
      repair: { id: "report-system-fault", params: { component: "project-promotion" } },
    };
    served.observeServingHeld([promotion]);
    served.observeServingHeld(
      [
        {
          code: "KST_STARTUP_UPGRADE_HELD",
          fault: "user",
          message: "A start is held.",
          repair: {
            id: "repair-held-source",
            params: { reason: "installed-dependencies", sourceMode: "history" },
          },
        },
      ],
      { replaceable: true },
    );
    const response = await snapshot();
    expect(response.status).toBe(503);
    expect(ownProjectBrowserBootHoldV1(await response.json()).diagnostic).toEqual(promotion);
  });

  it("replaceShellAssets pushes the new shell identity, serves the new shell and keeps the old modules readable", async () => {
    const base = `/m/b3-${"2".repeat(32)}.js`;
    const entryA = `/m/b3-${"1".repeat(32)}.js`;
    const entryB = `/m/b3-${"3".repeat(32)}.js`;
    const bytes = new Map([
      [entryA, enc.encode("export const helm = 'a'")],
      [entryB, enc.encode("export const helm = 'b'")],
      [base, enc.encode("export{}")],
    ]);
    const panel = (entry: string): ProjectShellPanelLibraryV1 => ({
      entry,
      base,
      preloads: [base, entry],
      modules: new Map([entry, base].map((url) => [url, bytes.get(url)!] as const)),
    });
    const shellWith = (entry: string, uiStylesheet: string) =>
      new ProjectShellAssets(
        {
          javascript: enc.encode("globalThis.__projectShell=true;"),
          stylesheet: enc.encode("[inert]{cursor:progress}"),
          uiStylesheet: enc.encode(uiStylesheet),
          graphJavascript: enc.encode("export class Graph {}"),
          highlighterJavascript: enc.encode(
            "export async function highlightCode(){return '<pre>test</pre>'}",
          ),
          sansFontLatin: new Uint8Array([1]),
          sansFontLatinExt: new Uint8Array([2]),
          programRuntimeJavascript: enc.encode(
            "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
          ),
        },
        panel(entry),
      );
    const value = fixture(0);
    const live = harness([value], ORIGIN, undefined, undefined, undefined, undefined, undefined, {
      panel: panel(entryA),
    });
    /** The shells authoring posts: each crosses as data, once per new identity. */
    const posted: string[] = [];
    live.events.subscribe((event) => {
      if (event.kind === "served" && event.update.kind === "shell")
        posted.push(projectShellAssetsFromData(structuredClone(event.update.shell)).identity);
    });
    const before = await (await live.gateway.handle(browserRequest("/"))).text();
    const browser = JSON.parse(
      /data-project-bootstrap>([^<]+)<\/script>/.exec(before)![1]!,
    ) as ProjectBrowserBootstrapV1;
    const oldUiStylesheet = /<link rel="stylesheet" href="([^"]+)">/.exec(before)![1]!;
    const feed = await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_PATHS_V1.events, browser.browserClientId, {
        headers: { accept: "text/event-stream" },
      }),
    );
    expect(feed.headers.get(PROJECT_SHELL_IDENTITY_HEADER)).toBe(shellIdentityOf(before));
    const reader = feed.body!.getReader();
    const next = async (): Promise<string> => new TextDecoder().decode((await reader.read()).value);

    const swapped = shellWith(entryB, "[data-helm]{display:flex}");
    expect(swapped.identity).not.toBe(shellIdentityOf(before));
    live.served.replaceShellAssets(swapped);
    expect(await next()).toBe(
      `id: pbe1.shell.0\nevent: shell\ndata: ${JSON.stringify({ revision: 1, kind: "shell", identity: swapped.identity })}\n\n`,
    );
    const after = await (await live.gateway.handle(browserRequest("/"))).text();
    expect(shellIdentityOf(after)).toBe(swapped.identity);
    expect(after).toContain(`data-helm-module="${entryB}"`);
    expect(after).toContain(`href="${swapped.manifest.uiStylesheet.path}"`);
    // A document that has not reloaded yet still loads the replaced panel modules and stylesheet.
    expect(await (await live.gateway.handle(browserRequest(entryA))).text()).toBe(
      "export const helm = 'a'",
    );
    expect(await (await live.gateway.handle(browserRequest(entryB))).text()).toBe(
      "export const helm = 'b'",
    );
    expect(await (await live.gateway.handle(browserRequest(oldUiStylesheet))).text()).toBe(
      "[data-helm]{display:block}",
    );

    // The stream opened before any publication receives the first release.
    await live.served.reopen(value.request, { record: value.record });
    expect(await next()).toContain(
      `id: pbe1.project-epoch.${value.record.promotionCursor.seq}\nevent: release\n`,
    );
    // An identical shell pushes nothing; another one rides at the release position.
    live.served.replaceShellAssets(shellWith(entryB, "[data-helm]{display:flex}"));
    const third = shellWith(entryA, "[data-helm]{display:grid}");
    live.served.replaceShellAssets(third);
    expect(await next()).toBe(
      `id: pbe1.project-epoch.${value.record.promotionCursor.seq}\nevent: shell\n` +
        `data: ${JSON.stringify({ revision: 1, kind: "shell", identity: third.identity })}\n\n`,
    );
    expect(posted).toEqual([swapped.identity, third.identity]);
    // Serving refuses shell data whose bytes or panel do not match what it names.
    const data = third.data();
    expect(() =>
      projectShellAssetsFromData({ ...data, stylesheet: enc.encode("[inert]{}") }),
    ).toThrow("project shell data differs from its identity");
    expect(() =>
      projectShellAssetsFromData({ ...data, panel: { ...data.panel!, modules: new Map() } }),
    ).toThrow("project shell data has a panel module list without its modules");
    await reader.cancel();
    const reconnect = await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_PATHS_V1.events, browser.browserClientId, {
        headers: { accept: "text/event-stream" },
      }),
    );
    expect(reconnect.headers.get(PROJECT_SHELL_IDENTITY_HEADER)).toBe(third.identity);
    await reconnect.body!.cancel();
    // A reset refuses every client, which reloads onto the current shell: replaced bytes go.
    expect((await live.gateway.handle(browserRequest(oldUiStylesheet))).status).toBe(200);
    live.served.reset();
    expect((await live.gateway.handle(browserRequest(oldUiStylesheet))).status).not.toBe(200);
    expect((await live.gateway.handle(browserRequest(entryB))).status).not.toBe(200);
    expect((await live.gateway.handle(browserRequest(entryA))).status).toBe(200);
  });

  it("a hold while no release is served ends the pre-publication streams, so the page reads the coded hold", async () => {
    const listeners = new Set<ProjectActivityEmit>();
    const emit = (event: ProjectActivityEventV1): void => {
      for (const listener of listeners) listener(event);
    };
    const { gateway, served } = harness(
      [fixture(0)],
      ORIGIN,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        subscribeActivity: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    );
    const browser = await bootstrap(gateway);
    const events = (): Promise<Response> =>
      gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.events, browser.browserClientId, {
          headers: { accept: "text/event-stream" },
        }),
      );
    const coded = async (response: Response) => {
      expect(response.status).toBe(503);
      return ownProjectBrowserBootHoldV1(await response.json());
    };
    let feed = await events();
    expect(feed.status).toBe(200);
    emit({
      kind: "delivery-held",
      revision: 2,
      acceptedRecordId: "aprr3_b3:held",
      stage: "lifecycle-pending",
      diagnostic: {
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
        fault: "system",
        message: "candidate predecessor is missing",
      },
    });
    expect((await feed.body!.getReader().read()).done).toBe(true);
    expect((await coded(await events())).diagnostic.code).toBe(
      "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
    );

    // A repair's delivery clears the hold and the stream opens; its own hold ends it again.
    emit({
      kind: "delivery-started",
      revision: 3,
      acceptedRecordId: "aprr3_b3:repair",
      acceptedRevisionId: `apr2_b3:${"0".repeat(32)}`,
      shortLength: 7,
    });
    feed = await events();
    expect(feed.status).toBe(200);
    served.observeServingHeld([
      {
        code: "KST_PUBLICATION_HELD",
        fault: "system",
        message: "serving held",
      },
    ]);
    expect((await feed.body!.getReader().read()).done).toBe(true);
    expect((await coded(await events())).diagnostic.code).toBe("KST_PUBLICATION_HELD");
  });

  it("while the open binds its ports, an unbound port's route waits for it and a feed opened before it ends", async () => {
    let wire!: () => void;
    const portsWired = new Promise<void>((resolve) => {
      wire = resolve;
    });
    let dependencies: ProjectBrowserDependencyPortV1 | undefined;
    let helm: { list(): Promise<{ sessions: [] }> } | undefined;
    const { gateway } = harness(
      [fixture(0)],
      ORIGIN,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { dependencies: () => dependencies, helm: () => helm as never, portsWired },
    );
    const browser = await bootstrap(gateway);
    const command = (path: string): Promise<Response> =>
      gateway.handle(
        clientRequest(path, browser.browserClientId, {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body: JSON.stringify({ kind: "status" }),
        }),
      );
    const openFeed = () =>
      gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.events, browser.browserClientId, {
          headers: { accept: "text/event-stream" },
        }),
      );
    // A pre-publication feed opens at once.
    const feed = await openFeed();
    expect(feed.status).toBe(200);
    const answered = { dependencies: false, helm: false };
    const pending = command("/__karst/dependencies/commands").then((response) => {
      answered.dependencies = true;
      return response;
    });
    const listed = gateway
      .handle(clientRequest(CONVERSATION_PATHS_V1.collection, browser.browserClientId))
      .then((response) => {
        answered.helm = true;
        return response;
      });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(answered).toEqual({ dependencies: false, helm: false });
    dependencies = {
      run: vi.fn(),
      confirm: vi.fn(),
      status: () => ({ pending: null, last: null, ended: [], waiting: [] }),
      direct: async () => [],
    };
    helm = { list: async () => ({ sessions: [] }) };
    wire();
    const read = await pending;
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({
      pending: null,
      last: null,
      ended: [],
      waiting: [],
      direct: [],
    });
    const list = await listed;
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ sessions: [] });
    expect((await feed.body!.getReader().read()).done).toBe(true);
    // A feed opened once the ports are bound stays open.
    const later = await openFeed();
    expect(later.status).toBe(200);
    const reader = later.body!.getReader();
    const outcome = await Promise.race([
      reader.read().then((chunk) => (chunk.done ? "ended" : "data")),
      new Promise((resolve) => setTimeout(() => resolve("open"), 50)),
    ]);
    expect(outcome).not.toBe("ended");
    await reader.cancel();
    // A port the open did not bind answers its 404 at once afterwards.
    const history = await command("/__karst/history/commands");
    expect([history.status, await history.text()]).toEqual([404, "project-history-unavailable"]);
  });

  it("projects an uncoded hold onto a bounded system-fault boot hold", () => {
    const projected = projectBrowserBootHoldV1("publication-pending", {
      code: "E_UNKNOWN",
      message: "x".repeat(10_000),
    });
    expect(projected.diagnostic).toMatchObject({
      code: "KST_PROMOTION_STATE_FAILED",
      fault: "system",
      repair: { id: "report-system-fault", params: { component: "project-delivery" } },
    });
    expect(projected.diagnostic.message.length).toBe(2_048);
    expect(projected.diagnostic.message.startsWith("E_UNKNOWN: ")).toBe(true);
    expect(() => ownProjectBrowserBootHoldV1({ ...projected, stage: "elsewhere" })).toThrow(
      TypeError,
    );
  });

  function hostRequest(host: string, init: RequestInit = {}): Request {
    const headers = new Headers(init.headers);
    headers.set("host", host);
    return new Request(`http://${host}/`, { ...init, headers });
  }

  async function servedOrigin(response: Response): Promise<string | undefined> {
    const payload = /data-project-bootstrap>([^<]+)<\/script>/.exec(await response.text())?.[1];
    return payload === undefined
      ? undefined
      : (JSON.parse(payload) as ProjectBrowserBootstrapV1).browserOrigin;
  }

  it("admits only the loopback Host names on the default loopback bind", async () => {
    const { gateway } = harness();
    expect(gateway.bindHost).toBe("127.0.0.1");
    const named = await gateway.handle(hostRequest("localhost:3000"));
    expect(named.status).toBe(200);
    expect(await servedOrigin(named)).toBe("http://localhost:3000");
    expect(await servedOrigin(await gateway.handle(hostRequest("127.0.0.1:3000")))).toBe(ORIGIN);
    expect((await gateway.handle(hostRequest("192.168.1.5:3000"))).status).toBe(403);
    expect((await gateway.handle(hostRequest("rebind.example.test:3000"))).status).toBe(403);
    expect(
      (await gateway.handle(hostRequest("localhost:3000", { headers: { origin: ORIGIN } }))).status,
    ).toBe(403);
  });

  it("admits any Host on the browser port when bound to a non-loopback address", async () => {
    const { gateway } = harness([fixture(0)], ORIGIN, undefined, "0.0.0.0");
    expect(gateway.bindHost).toBe("0.0.0.0");
    const remote = await gateway.handle(hostRequest("192.168.1.5:3000"));
    expect(remote.status).toBe(200);
    expect(await servedOrigin(remote)).toBe("http://192.168.1.5:3000");
    expect((await gateway.handle(hostRequest("devbox.local:3000"))).status).toBe(200);
    expect((await gateway.handle(hostRequest("192.168.1.5:9000"))).status).toBe(403);
    expect(
      (await gateway.handle(hostRequest("192.168.1.5:3000", { headers: { origin: ORIGIN } })))
        .status,
    ).toBe(403);
    const mixed = new Request("http://192.168.1.5:3000/", { headers: { host: "127.0.0.1:3000" } });
    expect((await gateway.handle(mixed)).status).toBe(403);
    expect(() => harness([fixture(0)], ORIGIN, undefined, "example.test")).toThrow(TypeError);
  });

  it.each(["client-data", "browser-asset"] as const)(
    "serves %s data as immutable application/json at its content route",
    async (role) => {
      const dataBytes = enc.encode('{"revision":1}');
      const dataPath = clientDataUrl(digest(dataBytes));
      const misplaced = "/m/not-a-content-id.json";
      const value = fixture(0, false, {
        clientData: [
          { path: dataPath, role, bytes: dataBytes },
          { path: misplaced, role, bytes: dataBytes },
        ],
      });
      const live = harness([value]);
      await live.served.reopen(value.request, { record: value.record });
      const response = await live.gateway.handle(browserRequest(dataPath));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(await response.text()).toBe(value.clientData[0]!.content);
      const head = await live.gateway.handle(browserRequest(dataPath, { method: "HEAD" }));
      expect(head.status).toBe(200);
      expect(head.headers.get("content-type")).toBe("application/json");
      expect((await live.gateway.handle(browserRequest(dataPath, { method: "POST" }))).status).toBe(
        405,
      );
      expect((await live.gateway.handle(browserRequest(misplaced))).status).toBe(404);
      const module = await live.gateway.handle(browserRequest(value.module.servedPath));
      expect(module.headers.get("content-type")).toBe("text/javascript");
    },
  );

  // The release successor route and the preview successor form.
  describe("interpreted successor exchange", () => {
    const MAIN =
      'import { View } from "./view";\nexport default function App() { return <main><View /></main>; }\n';
    // Each label's NF record is compiled once for the describe; cases read it and never mutate it.
    const preparedRecords = new Map<string, Promise<PreparedNfRecord>>();
    function preparedFor(label: string): Promise<PreparedNfRecord> {
      let compiled = preparedRecords.get(label);
      if (compiled === undefined) {
        compiled = compileRecord(label);
        preparedRecords.set(label, compiled);
      }
      return compiled;
    }
    /** `label`'s record; with `previous`, carrying its client unit deltas against that record. */
    async function issuedRecordFor(label: string, previous?: string): Promise<IssuedRecordV1> {
      return issuedRecordOfPreparedV1(
        await preparedFor(label),
        previous === undefined ? undefined : await preparedFor(previous),
      );
    }
    async function compileRecord(label: string): Promise<PreparedNfRecord> {
      const project = await normalizeProjectModules(
        [
          { path: "app/main.tsx", source: MAIN },
          { path: "app/view.tsx", source: `export function View() { return <p>${label}</p>; }\n` },
        ],
        { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
      );
      const prepared = prepareApplicationClient({
        project,
        ssr: false,
        entry: "app/main.tsx#App",
        installedLibraryIdOf: (specifier: string) => `b3:lib-${specifier}`,
        defaults: {
          defaultExecutor: { client: "interpreter", server: "interpreter" },
          interpreterProfile: "relaxed",
        },
      });
      return prepared!;
    }
    const dataOf = (issuedRecords: readonly IssuedRecordV1[]) =>
      issuedRecords
        .flatMap((target) => [
          { path: clientDataUrl(target.id), bytes: target.recordBytes },
          ...[...target.recordParts].map(([id, bytes]) => ({ path: clientDataUrl(id), bytes })),
          ...target.roster.units.map((row) => ({
            path: clientDataUrl(row.unitId),
            bytes: target.units.get(row.unitId)!,
          })),
        ])
        .filter((row, index, rows) => rows.findIndex((other) => other.path === row.path) === index);
    const unitOf = (target: IssuedRecordV1, path: string) =>
      target.roster.units.find((row) => row.path === path)!.unitId;
    /** The record a page running `basis` holds: an application message carries the record as its delta from it. */
    const held = (basis: IssuedRecordV1) => (id: string) =>
      id === basis.id
        ? decodeNfRecordV1(basis.recordBytes, { verify: "stored" }, (part) =>
            basis.recordParts.get(part)!,
          )
        : undefined;

    it("answers a release successor with only the units the page's record lacks", async () => {
      const saved = await issuedRecordFor("one");
      const next = await issuedRecordFor("two");
      const value = fixture(0, false, { clientData: dataOf([saved, next]) });
      const live = harness([value]);
      const retention = live.interpreted;
      await live.served.reopen(value.request, { record: value.record });
      const browser = await bootstrap(live.gateway);
      const snapshot = (await (
        await live.gateway.handle(
          clientRequest("/__karst/project/snapshot", browser.browserClientId),
        )
      ).json()) as { release: ProjectBrowserReleaseV1 };
      const ask = (
        body: unknown,
        init: { clientId?: string; method?: string; headers?: Record<string, string> } = {},
      ) =>
        live.gateway.handle(
          clientRequest(INTERPRETED_SUCCESSOR_PATH_V1, init.clientId ?? browser.browserClientId, {
            method: init.method ?? "POST",
            headers: {
              origin: ORIGIN,
              "content-type": "application/json",
              ...releaseHeaders(snapshot.release),
              ...init.headers,
            },
            ...(init.method === "GET" ? {} : { body: JSON.stringify(body) }),
          }),
        );

      const following = await ask({ revision: 1, have: saved.id, want: next.id });
      expect(following.status).toBe(200);
      expect(following.headers.get(PROJECT_BROWSER_PUBLICATION_HEADER)).toBe(
        snapshot.release.publicationRef,
      );
      const message = decodeNfSuccessorV1(
        new Uint8Array(await following.arrayBuffer()),
        { verify: "stored" },
        held(saved),
      );
      expect(message).toMatchObject({
        basis: saved.id,
        record: { id: next.id },
        correspondence: null,
        binding: { kind: "release", revision: snapshot.release },
      });
      expect(message.units.map((unit) => unit.id)).toEqual([unitOf(next, "app/view.tsx")]);

      // The retained authoring transition gives evidence for exactly its predecessor.
      retention.retain(next, { predecessor: saved.id, step: "accepted", breaks: [] });
      const carried = decodeNfSuccessorV1(
        new Uint8Array(
          await (await ask({ revision: 1, have: saved.id, want: next.id })).arrayBuffer(),
        ),
        { verify: "stored" },
        held(saved),
      );
      expect(carried.correspondence).toMatchObject({
        previous: saved.id,
        next: next.id,
        step: "accepted",
      });
      // An opening page, or one whose record is retained nowhere, receives every unit.
      for (const have of [null, `b3:${"9".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`]) {
        const full = decodeNfSuccessorV1(
          new Uint8Array(await (await ask({ revision: 1, have, want: next.id })).arrayBuffer()),
          { verify: "stored" },
        );
        expect(full).toMatchObject({ basis: null, correspondence: null });
        expect(full.units).toHaveLength(2);
      }

      expect(
        (
          await ask({
            revision: 1,
            have: null,
            want: `b3:${"8".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
          })
        ).status,
      ).toBe(404);
      expect((await ask({ revision: 1, want: next.id })).status).toBe(400);
      expect((await ask({}, { method: "GET" })).status).toBe(405);
      expect(
        (
          await ask(
            { revision: 1, have: null, want: next.id },
            { clientId: `pbc1_${"7".repeat(32)}` },
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await live.gateway.handle(
            clientRequest(INTERPRETED_SUCCESSOR_PATH_V1, browser.browserClientId, {
              method: "POST",
              headers: { "content-type": "application/json", ...releaseHeaders(snapshot.release) },
              body: JSON.stringify({ revision: 1, have: null, want: next.id }),
            }),
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await ask(
            { revision: 1, have: null, want: next.id },
            {
              headers: {
                [PROJECT_BROWSER_REVISION_HEADER]: `b3:${"6".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
              },
            },
          )
        ).status,
      ).toBe(409);
    });

    it("answers a coded 503 when a release successor reads a published unit that is corrupt or missing", async () => {
      const saved = await issuedRecordFor("one");
      const next = await issuedRecordFor("two");
      const view = clientDataUrl(unitOf(next, "app/view.tsx"));
      const corrupt = dataOf([saved, next]).map((row) =>
        row.path === view ? { ...row, bytes: enc.encode('{"corrupt":true}') } : row,
      );
      const missing = dataOf([saved, next]).filter((row) => row.path !== view);
      for (const [rows, code] of [
        [corrupt, "KST_EXECUTION_UNIT_UNDECODABLE"],
        [missing, "KST_HISTORY_INTEGRITY_FAILED"],
      ] as const) {
        const value = fixture(0, false, { clientData: rows });
        const live = harness([value]);
        await live.served.reopen(value.request, { record: value.record });
        const browser = await bootstrap(live.gateway);
        const { release } = (await (
          await live.gateway.handle(
            clientRequest("/__karst/project/snapshot", browser.browserClientId),
          )
        ).json()) as { release: ProjectBrowserReleaseV1 };
        const answer = await live.gateway.handle(
          clientRequest(INTERPRETED_SUCCESSOR_PATH_V1, browser.browserClientId, {
            method: "POST",
            headers: {
              origin: ORIGIN,
              "content-type": "application/json",
              ...releaseHeaders(release),
            },
            body: JSON.stringify({ revision: 1, have: saved.id, want: next.id }),
          }),
        );
        expect(answer.status).toBe(503);
        expect(await answer.json()).toMatchObject({
          revision: 1,
          kind: "refused",
          diagnostics: [{ code, fault: "system" }],
        });
      }
    });

    // The push option. The event carries the message against the previously published record.
    describe("pushed successor", () => {
      const decoder = new TextDecoder();
      async function twoReleases(push?: boolean, retain = false) {
        const saved = await issuedRecordFor("one");
        const next = await issuedRecordFor("two", "one");
        const data = dataOf([saved, next]);
        const first = fixture(0, false, { clientData: data, interpretedRecord: saved.id });
        const second = fixture(1, false, { clientData: data, interpretedRecord: next.id });
        const live = harness(
          [first, second],
          ORIGIN,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          push === undefined ? {} : { pushInterpretedSuccessor: push },
        );
        // As the materializer leases each built release's record.
        if (retain) for (const target of [saved, next]) live.interpreted.retain(target);
        await live.served.reopen(first.request, { record: first.record });
        const browser = await bootstrap(live.gateway);
        await live.gateway.handle(
          clientRequest("/__karst/project/snapshot", browser.browserClientId),
        );
        const stream = await live.gateway.handle(
          clientRequest("/__karst/project/events", browser.browserClientId, {
            headers: { accept: "text/event-stream", "last-event-id": "pbe1.project-epoch.0" },
          }),
        );
        const reader = stream.body!.getReader();
        // The NF bytes hashed while the second release is issued and pushed.
        const hashed = new Map<string, number>();
        const global = globalThis as { __karstWorkSinkV1?: unknown };
        const previous = global.__karstWorkSinkV1;
        global.__karstWorkSinkV1 = {
          count: (name: string, amount = 1) => {
            if (name.startsWith("program.nf-")) hashed.set(name, (hashed.get(name) ?? 0) + amount);
          },
          span: () => undefined,
          mark: () => undefined,
        };
        let frame: string;
        try {
          await live.served.reopen(second.request, { record: second.record });
          frame = decoder.decode((await reader.read()).value);
        } finally {
          global.__karstWorkSinkV1 = previous;
        }
        await reader.cancel();
        const event = JSON.parse(/\ndata: (.*)\n\n$/u.exec(frame)![1]!) as {
          release: ProjectBrowserReleaseV1;
          interpreted?: { basis: string | null; want: string; message: object };
        };
        return { saved, next, live, browser, frame, event, hashed };
      }

      // The issuer's retained records (target and basis) are used as is; the
      // publication's copies of their records are read and verified only when they are not retained.
      it("pushes a retained record without hashing, and verifies an unretained record from the publication", async () => {
        const retained = await twoReleases(undefined, true);
        expect(retained.event.interpreted).toMatchObject({
          basis: retained.saved.id,
          want: retained.next.id,
        });
        expect([...retained.hashed]).toEqual([]);
        const durable = await twoReleases();
        // The retained record carries its view unit delta against the previous record, so its
        // message carries the delta; the publication's copy of the record does not, so that
        // message carries the unit's bytes.
        const sent = (event: typeof durable.event) =>
          (event.interpreted!.message as { units: { delta?: unknown }[] }).units.map(
            (unit) => unit.delta !== undefined,
          );
        expect([sent(retained.event), sent(durable.event)]).toEqual([[true], [false]]);
        const page = [...(await preparedFor("one")).units.values()];
        const units = (event: typeof durable.event, saved: IssuedRecordV1) =>
          decodeNfSuccessorV1(event.interpreted!.message, { verify: "stored" }, held(saved), (id) =>
            page.find((unit) => unit.id === id),
          ).units.map((unit) => [unit.id, unit.node.id]);
        expect(units(durable.event, durable.saved)).toEqual(units(retained.event, retained.saved));
        // Both records and the one unit sent.
        expect(Object.fromEntries(durable.hashed)).toEqual({
          "program.nf-record-id.bytes":
            durable.saved.recordBytes.byteLength + durable.next.recordBytes.byteLength,
          "program.nf-unit-id.bytes": durable.next.units.get(unitOf(durable.next, "app/view.tsx"))!
            .byteLength,
        });
      });

      it("embeds the message against the previous release's record, equal to what the request answers", async () => {
        const { saved, next, live, browser, event } = await twoReleases();
        expect(event.interpreted).toMatchObject({ basis: saved.id, want: next.id });
        const message = decodeNfSuccessorV1(
          event.interpreted!.message,
          { verify: "stored" },
          held(saved),
        );
        expect(message).toMatchObject({
          basis: saved.id,
          record: { id: next.id },
          binding: { kind: "release", revision: event.release },
        });
        expect(message.units.map((unit) => unit.id)).toEqual([unitOf(next, "app/view.tsx")]);
        const answered = await live.gateway.handle(
          clientRequest(INTERPRETED_SUCCESSOR_PATH_V1, browser.browserClientId, {
            method: "POST",
            headers: {
              origin: ORIGIN,
              "content-type": "application/json",
              ...releaseHeaders(event.release),
            },
            body: JSON.stringify({ revision: 1, have: saved.id, want: next.id }),
          }),
        );
        expect(JSON.parse(decoder.decode(new Uint8Array(await answered.arrayBuffer())))).toEqual(
          event.interpreted!.message,
        );
      });

      it("sends the bare event when the switch is off, and for the first release", async () => {
        const { frame, event } = await twoReleases(false);
        expect(event.interpreted).toBeUndefined();
        // The carried manifest text may name `interpreted`; the frame has no such member.
        expect(frame).not.toContain('"interpreted":{');
        const bare = fixture(0, false, { clientData: dataOf([await issuedRecordFor("one")]) });
        const live = harness([bare]);
        await live.served.reopen(bare.request, { record: bare.record });
        const browser = await bootstrap(live.gateway);
        const reader = (
          await live.gateway.handle(
            clientRequest("/__karst/project/events", browser.browserClientId, {
              headers: { accept: "text/event-stream" },
            }),
          )
        ).body!.getReader();
        expect(decoder.decode((await reader.read()).value)).not.toContain('"interpreted":{');
        await reader.cancel();
      });

      it("carries the revision manifest, equal to what the revision route answers", async () => {
        const { live, browser, event, frame } = await twoReleases();
        const carried = (event as { revisionManifest?: string }).revisionManifest;
        expect(carried).toBeTypeOf("string");
        const answered = await live.gateway.handle(
          clientRequest(event.release.revision.path, browser.browserClientId, {
            headers: releaseHeaders(event.release),
          }),
        );
        expect(answered.status).toBe(200);
        const bytes = new Uint8Array(await answered.arrayBuffer());
        expect(decoder.decode(bytes)).toBe(carried);
        expect(bytes.byteLength).toBe(event.release.revision.bytes);
        // Beyond the SSE bounds the event drops the manifest first, then the pushed message.
        const record = live.served.activeRecord!;
        const pushed = {
          basis: event.interpreted!.basis,
          want: event.interpreted!.want,
          message: new TextEncoder().encode(JSON.stringify(event.interpreted!.message)),
        };
        const huge = "x".repeat(PROJECT_BROWSER_BOUNDS_V1.sseMaxFieldBytes);
        const parse = (bytes: Uint8Array) =>
          JSON.parse(/\ndata: (.*)\n\n$/u.exec(decoder.decode(bytes))![1]!) as Record<
            string,
            unknown
          >;
        const fallback = parse(
          encodeEvent(record, event.release, {}, false, undefined, pushed, huge),
        );
        expect(fallback).not.toHaveProperty("revisionManifest");
        expect(fallback["interpreted"]).toEqual(event.interpreted);
        expect(frame.length).toBeLessThan(PROJECT_BROWSER_BOUNDS_V1.sseMaxEventBytes);
      });

      it("raises the SSE bounds to one immutable asset", () => {
        expect(PROJECT_BROWSER_BOUNDS_V1).toMatchObject({
          sseMaxEventBytes: PROJECT_BROWSER_BOUNDS_V1.immutableAssetBytes,
          sseMaxFieldBytes: PROJECT_BROWSER_BOUNDS_V1.immutableAssetBytes,
          immutableAssetBytes: 8 * 1024 * 1024,
        });
      });
    });

    it("answers a preview only as a successor message against the record the page names", async () => {
      const saved = await issuedRecordFor("one");
      const next = await issuedRecordFor("two");
      const { gateway, served, value, browser, snapshot, activity, interpreted } =
        await activeHarness();
      // As the materializer leases the release's record: serving holds the preview's saved record.
      interpreted.retain(saved);
      const installed = await gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.clientState, browser.browserClientId, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "content-type": "application/json",
            ...releaseHeaders(snapshot.release),
          },
          body: installedBody(value.record.promotionCursor, snapshot.release),
        }),
      );
      expect(installed.status).toBe(200);
      const read = (have?: string) =>
        gateway.handle(
          clientRequest("/__karst/preview", browser.browserClientId, {
            headers: {
              ...releaseHeaders(snapshot.release),
              ...(have === undefined ? {} : { [INTERPRETED_HAVE_HEADER_V1]: have }),
            },
          }),
        );
      expect(await (await read(saved.id)).json()).toEqual({ revision: 1, kind: "saved" });
      const events = await gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.events, browser.browserClientId, {
          headers: {
            accept: "text/event-stream",
            "last-event-id": `pbe1.${value.record.promotionCursor.epoch}.${value.record.promotionCursor.seq}`,
          },
        }),
      );
      expect(events.status).toBe(200);
      const reader = events.body!.getReader();

      const head = value.record.acceptedHead;
      const basis = {
        head,
        accepted: {
          acceptedRevisionId: value.record.acceptedRevisionId,
          acceptedRecordId: value.record.acceptedRecordId,
        },
      } as unknown as Parameters<typeof served.publishApplicationPreview>[0];
      const preview = {
        revision: 1 as const,
        kind: "preview" as const,
        epoch: "e1",
        callId: `ati1_b3:${"4".repeat(32)}`,
        partialProjectionId: `pcp1_b3:${"5".repeat(32)}`,
      };
      const transition = { predecessor: saved.id, step: "candidate" as const, breaks: [] };
      expect(served.publishApplicationPreview(basis, preview, { saved, next, transition })).toBe(
        true,
      );
      expect(new TextDecoder().decode((await reader.read()).value)).toContain(
        '"kind":"preview-changed"',
      );

      // One form: a request without the have header is refused.
      expect((await read()).status).toBe(400);
      const answer = await read(saved.id);
      expect(answer.status).toBe(200);
      const body = (await answer.json()) as { kind: string; successor: unknown };
      expect(body.kind).toBe("preview");
      const message = decodeNfSuccessorV1(
        body.successor as object,
        { verify: "issuer" },
        held(saved),
      );
      expect(message).toMatchObject({
        basis: saved.id,
        record: { id: next.id },
        correspondence: { previous: saved.id, next: next.id, step: "candidate" },
        binding: {
          kind: "preview",
          epoch: "e1",
          callId: `ati1_b3:${"4".repeat(32)}`,
          partialProjectionId: preview.partialProjectionId,
          release: snapshot.release,
        },
      });
      expect(message.units.map((unit) => unit.id)).toEqual([unitOf(next, "app/view.tsx")]);
      // Another basis: every unit it lacks and no carried state.
      const cold = decodeNfSuccessorV1(
        ((await (await read("none")).json()) as { successor: object }).successor,
        { verify: "stored" },
      );
      expect(cold).toMatchObject({ basis: null, correspondence: null });
      expect(cold.units).toHaveLength(2);
      expect((await read("not-a-record")).status).toBe(400);
      served.revertApplicationPreview("e1");
      expect(new TextDecoder().decode((await reader.read()).value)).toContain(
        '"kind":"preview-invalidated"',
      );
      expect(await (await read(saved.id)).json()).toEqual({ revision: 1, kind: "saved" });

      // A preview its save ended sends no revert and stays served, so a page whose fetch lands
      // after the save keeps it; the release that follows replaces it. The next event a page
      // reads is therefore the next preview's.
      const event = async () => new TextDecoder().decode((await reader.read()).value);
      // Delivery aborts the server of each saved preview reverted instead of released.
      const awaitingReverted: string[] = [];
      served.onAwaitingPreviewReverted((epoch) => awaitingReverted.push(epoch));
      expect(served.previewServable(basis)).toBeDefined();
      const awaitingRelease = async (epoch: string) => {
        expect(
          served.publishApplicationPreview(
            basis,
            { ...preview, epoch },
            { saved, next, transition },
          ),
        ).toBe(true);
        expect(await event()).toContain('"kind":"preview-changed"');
        served.revertApplicationPreview(epoch, { untilRelease: true });
        expect(((await (await read(saved.id)).json()) as { kind: string }).kind).toBe("preview");
      };
      await awaitingRelease("e2");
      // A record a newer one superseded holds late (its folder install met the newer save's
      // files): no hold. The awaiting preview stays served, and the next save's preview awaits
      // its release, so no page re-runs the saved record before it.
      const holdDelivery = (supersededBy?: string, acceptedRecordId = "aprr3_b3:held") =>
        activity({
          kind: "delivery-held",
          revision: 2,
          acceptedRecordId,
          stage: "lifecycle-pending",
          diagnostic: {
            code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
            fault: "system",
            message: "candidate predecessor is missing",
            repair: { id: "report-system-fault", params: { component: "local-process" } },
          },
          ...(supersededBy === undefined ? {} : { supersededBy }),
        });
      holdDelivery("aprr3_b3:newer");
      expect(awaitingReverted).toEqual([]);
      expect(((await (await read(saved.id)).json()) as { kind: string }).kind).toBe("preview");
      await awaitingRelease("e3");
      // A held delivery broadcasts no release: the preview reverts on every page.
      const started = () =>
        activity({
          kind: "delivery-started",
          revision: 3,
          acceptedRecordId: "aprr3_b3:next",
          acceptedRevisionId: `apr2_b3:${"0".repeat(32)}`,
          shortLength: 7,
        });
      holdDelivery();
      expect(await event()).toContain('"kind":"preview-invalidated"');
      expect(await (await read(saved.id)).json()).toEqual({ revision: 1, kind: "saved" });
      // A hold recorded before the save marks its preview (a delivery that failed at once)
      // reverts it at once.
      expect(
        served.publishApplicationPreview(
          basis,
          { ...preview, epoch: "e4" },
          { saved, next, transition },
        ),
      ).toBe(true);
      expect(await event()).toContain('"kind":"preview-changed"');
      served.revertApplicationPreview("e4", { untilRelease: true });
      expect(await event()).toContain('"kind":"preview-invalidated"');
      // A hold of the served record (the one the preview runs over), recorded before the save or
      // after it, is an earlier record's: it brings no news of the save's release, so the save's
      // preview stays served until its own release lands or is held.
      started();
      const servedRecord = value.record.acceptedRecordId;
      holdDelivery(undefined, servedRecord);
      await awaitingRelease("e5");
      holdDelivery(undefined, servedRecord);
      expect(awaitingReverted).toEqual(["e3", "e4"]);
      expect(((await (await read(saved.id)).json()) as { kind: string }).kind).toBe("preview");
      // The save's own release is held: the preview reverts on every page.
      activity({
        kind: "delivery-started",
        revision: 3,
        acceptedRecordId: "aprr3_b3:own",
        acceptedRevisionId: `apr2_b3:${"0".repeat(32)}`,
        shortLength: 7,
      });
      holdDelivery(undefined, "aprr3_b3:own");
      expect(await event()).toContain('"kind":"preview-invalidated"');
      expect(await (await read(saved.id)).json()).toEqual({ revision: 1, kind: "saved" });
      expect(awaitingReverted).toEqual(["e3", "e4", "e5"]);
      // A startup serving hold names no record: it leaves the save's preview served too. Once the
      // next delivery starts, admissions closing before its release revert the preview.
      started();
      served.observeServingHeld([
        {
          code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
          fault: "system",
          message: "serving context is missing",
        },
      ]);
      await awaitingRelease("e6");
      served.closeAdmissions("reconciling");
      expect(await event()).toContain('"kind":"preview-invalidated"');
      expect(awaitingReverted).toEqual(["e3", "e4", "e5", "e6"]);
      // A gateway that is not active serves no preview basis.
      expect(served.previewServable(basis)).toBeUndefined();
      await reader.cancel();
    });

    it("reverts a saved preview at its save when serving refused the promotion it runs over", async () => {
      const saved = await issuedRecordFor("one");
      const next = await issuedRecordFor("two");
      const { served, value, interpreted } = await activeHarness();
      interpreted.retain(saved);
      const basis = {
        head: value.record.acceptedHead,
        accepted: {
          acceptedRevisionId: value.record.acceptedRevisionId,
          acceptedRecordId: value.record.acceptedRecordId,
        },
      } as unknown as Parameters<typeof served.publishApplicationPreview>[0];
      const transition = { predecessor: saved.id, step: "candidate" as const, breaks: [] };
      const awaitingReverted: string[] = [];
      served.onAwaitingPreviewReverted((epoch) => awaitingReverted.push(epoch));
      expect(
        served.publishApplicationPreview(
          basis,
          { revision: 1, kind: "preview", epoch: "e1", callId: `ati1_b3:${"4".repeat(32)}` },
          { saved, next, transition },
        ),
      ).toBe(true);
      // Serving refused the promotion after the preview published over it (a channel's ack
      // window): the refused hold names the preview's own record, and no delivery hold replaces
      // it before the next promotion, so the save's preview reverts at once.
      expect(
        served.refused({
          cursor: value.record.promotionCursor,
          diagnostic: {
            code: "KST_PUBLICATION_HELD",
            fault: "system",
            message: "publication crossing refused",
          },
        }),
      ).toBe(value.record);
      expect(served.revertApplicationPreview("e1", { untilRelease: true })).toBe(false);
      expect(awaitingReverted).toEqual(["e1"]);
    });

    it("marks a page's server-function POST for the host only while a partial preview is shown to it", async () => {
      const saved = await issuedRecordFor("one");
      const next = await issuedRecordFor("two");
      const marks: (boolean | undefined)[] = [];
      const { gateway, served, value, browser, snapshot, interpreted } = await activeHarness(
        fixture(0),
        {
          async forward(_record, _request, _attempt, _coverage, _mint, partialPreview) {
            marks.push(partialPreview);
            return Response.json({ ok: true }, { headers: { "x-server-function-format": "8" } });
          },
        },
      );
      interpreted.retain(saved);
      const headers = { origin: ORIGIN, ...releaseHeaders(snapshot.release) };
      const call = (method: "GET" | "POST") =>
        gateway.handle(
          clientRequest("/_server/data/sha256%3Amanaged-action", browser.browserClientId, {
            method,
            headers: { ...headers, "content-type": "application/json" },
            ...(method === "POST" ? { body: "[]" } : {}),
          }),
        );
      const basis = {
        head: value.record.acceptedHead,
        accepted: {
          acceptedRevisionId: value.record.acceptedRevisionId,
          acceptedRecordId: value.record.acceptedRecordId,
        },
      } as unknown as Parameters<typeof served.publishApplicationPreview>[0];
      const transition = { predecessor: saved.id, step: "candidate" as const, breaks: [] };
      const publish = (epoch: string, partial: boolean) =>
        served.publishApplicationPreview(
          basis,
          {
            revision: 1,
            kind: "preview",
            epoch,
            callId: `ati1_b3:${"4".repeat(32)}`,
            ...(partial ? { partialProjectionId: `pcp1_b3:${"5".repeat(32)}` } : {}),
          },
          { saved, next, transition },
        );
      // A page that has not stated its installed release is shown no preview.
      expect(publish("e1", true)).toBe(true);
      await call("POST");
      expect(
        (
          await gateway.handle(
            clientRequest(PROJECT_BROWSER_PATHS_V1.clientState, browser.browserClientId, {
              method: "POST",
              headers: { ...headers, "content-type": "application/json" },
              body: installedBody(value.record.promotionCursor, snapshot.release),
            }),
          )
        ).status,
      ).toBe(200);
      await call("POST");
      await call("GET");
      served.revertApplicationPreview("e1");
      await call("POST");
      expect(publish("e2", false)).toBe(true);
      await call("POST");
      expect(marks).toEqual([false, true, false, false, false]);
    });

    /**
     * A gateway serving the release whose publication names `saved` and publishes `published`'s
     * client data, with a page installed on it; `lease` holds `saved` in authoring's retention (and
     * so in serving's copy), as the materializer does for a built release. Every event reaches
     * serving as a structured clone, as it crosses to a Worker.
     */
    async function previewHarness(
      saved: IssuedRecordV1,
      published: readonly IssuedRecordV1[],
      lease: boolean,
      /** The publication's client data rows; default every row of `published`. */
      clientData = dataOf(published),
    ) {
      const reported: unknown[] = [];
      const port = createAuthoringEvents((error) => reported.push(error));
      const events: AuthoringEventPortV1 = Object.freeze({
        subscribe: (listener: (event: AuthoringEventV1) => void) => port.subscribe(listener),
        post: (event: AuthoringEventV1) => port.post(structuredClone(event)),
        get delivering() {
          return port.delivering;
        },
        initially: (read: () => readonly AuthoringEventV1[]) => port.initially(read),
      });
      /** Each `preview` update as serving received it. */
      const posted: Extract<ServedReleaseUpdateV1, { readonly kind: "preview" }>[] = [];
      port.subscribe((event) => {
        if (event.kind === "served" && event.update.kind === "preview") posted.push(event.update);
      });
      const value = fixture(0, false, { clientData, interpretedRecord: saved.id });
      const live = harness([value], ORIGIN, undefined, undefined, undefined, undefined, undefined, {
        events,
      });
      if (lease) live.interpreted.retain(saved);
      await live.served.reopen(value.request, { record: value.record });
      const browser = await bootstrap(live.gateway);
      const release = (
        (await (
          await live.gateway.handle(
            clientRequest("/__karst/project/snapshot", browser.browserClientId),
          )
        ).json()) as { release: ProjectBrowserReleaseV1 }
      ).release;
      const installed = await live.gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.clientState, browser.browserClientId, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "content-type": "application/json",
            ...releaseHeaders(release),
          },
          body: installedBody(value.record.promotionCursor, release),
        }),
      );
      expect(installed.status).toBe(200);
      const basis = {
        head: value.record.acceptedHead,
        accepted: {
          acceptedRevisionId: value.record.acceptedRevisionId,
          acceptedRecordId: value.record.acceptedRecordId,
        },
      } as unknown as Parameters<typeof live.served.publishApplicationPreview>[0];
      /** The page's preview answer, naming the record it runs (`none`: no record). */
      const ask = (have: string) =>
        live.gateway.handle(
          clientRequest("/__karst/preview", browser.browserClientId, {
            headers: { ...releaseHeaders(release), [INTERPRETED_HAVE_HEADER_V1]: have },
          }),
        );
      /** The answer's text. */
      const read = async (have: string) => (await ask(have)).text();
      const publish = (
        epoch: string,
        interpreted: Parameters<typeof live.served.publishApplicationPreview>[2],
      ) =>
        live.served.publishApplicationPreview(
          basis,
          { revision: 1, kind: "preview", epoch, callId: `ati1_b3:${"4".repeat(32)}` },
          interpreted,
        );
      return { ...live, reported, posted, ask, read, publish };
    }

    // Warm = cold for the preview event's reuse rule: serving issues from the candidate's posted
    // units plus the saved record it holds exactly what the whole candidate record issues.
    it("issues a preview from the units its saved record lacks as from the whole candidate record", async () => {
      // Several edits: the release runs "three", a page may still run "one" or nothing.
      const older = await issuedRecordFor("one");
      const saved = await issuedRecordFor("three");
      const next = await issuedRecordFor("four", "three");
      const transition = { predecessor: saved.id, step: "candidate" as const, breaks: [] };
      // The saved record from serving's leased copy, or from the release's published client data.
      for (const lease of [true, false]) {
        const live = await previewHarness(saved, [older, saved], lease);
        expect(live.publish("e1", { saved, next, transition })).toBe(true);
        expect(live.reported).toEqual([]);
        // The event carries the one unit and the parts the saved record lacks.
        const event = live.posted[0]?.interpreted;
        expect(event!.next.basis).toBe(saved.id);
        expect([...event!.next.units.keys()]).toEqual([unitOf(next, "app/view.tsx")]);
        expect([...event!.next.recordParts.keys()]).toEqual(
          [...next.recordParts.keys()].filter((id) => !saved.recordParts.has(id)),
        );
        expect(next.roster.units.length).toBeGreaterThan(event!.next.units.size);
        const text = new TextDecoder();
        for (const [have, basis] of [
          [saved.id, saved],
          [older.id, older],
          ["none", null],
        ] as const) {
          const cold = issueInterpretedSuccessorV1({
            target: next,
            basis: basis === null ? null : { id: basis.id, roster: basis.roster },
            transition,
            binding: event!.binding,
          }).bytes;
          // The answer splices the message's bytes after `"successor":`.
          expect((await live.read(have)).endsWith(`"successor":${text.decode(cold)}}`)).toBe(true);
        }
      }
    });

    it("refuses with KST_PUBLICATION_HELD a preview whose unit or saved record serving does not hold, and ends the shown one", async () => {
      const saved = await issuedRecordFor("one");
      const next = await issuedRecordFor("two");
      const other = await issuedRecordFor("zero");
      const live = await previewHarness(saved, [saved], false);
      const transition = { predecessor: saved.id, step: "candidate" as const, breaks: [] };
      expect(live.publish("e1", { saved, next, transition })).toBe(true);
      expect(JSON.parse(await live.read(saved.id))).toMatchObject({ kind: "preview" });
      // Authoring's saved roster claims the candidate's view unit, which the saved record lacks:
      // the event carries no unit for it.
      expect(
        live.publish("e2", { saved: { ...saved, roster: next.roster }, next, transition }),
      ).toBe(true);
      expect(live.posted.at(-1)!.interpreted.next.units.size).toBe(0);
      expect(live.reported).toEqual([
        expect.objectContaining({
          code: "KST_PUBLICATION_HELD",
          message: expect.stringMatching(/crossing-mismatch.*in neither the preview nor/),
        }),
      ]);
      // The page is told and keeps the saved release.
      expect(JSON.parse(await live.read(saved.id))).toEqual({ revision: 1, kind: "saved" });
      // An event naming a saved record serving does not hold is never served. (Authoring posts
      // none: the next case. Serving checks the event itself.)
      const sent = live.posted[0]!;
      live.events.post({
        kind: "served",
        update: {
          ...sent,
          interpreted: { ...sent.interpreted, next: { ...sent.interpreted.next, basis: other.id } },
        },
      });
      expect(live.reported).toHaveLength(2);
      expect(live.reported[1]).toMatchObject({
        code: "KST_PUBLICATION_HELD",
        message: expect.stringContaining(
          `names saved record ${other.id}, which serving does not hold`,
        ),
      });
      expect(JSON.parse(await live.read(saved.id))).toEqual({ revision: 1, kind: "saved" });
      // A preview against the record it holds shows again.
      expect(live.publish("e4", { saved, next, transition })).toBe(true);
      expect(live.reported).toHaveLength(2);
      expect(JSON.parse(await live.read(saved.id))).toMatchObject({ kind: "preview" });
    });

    it("answers a coded 503 when a preview's fallback reads a published saved unit that is corrupt or missing", async () => {
      const saved = await issuedRecordFor("one");
      const next = await issuedRecordFor("two");
      const transition = { predecessor: saved.id, step: "candidate" as const, breaks: [] };
      // The unit both records share: a page on no record receives it from the saved record.
      const shared = clientDataUrl(unitOf(saved, "app/main.tsx"));
      const corrupt = dataOf([saved]).map((row) =>
        row.path === shared ? { ...row, bytes: enc.encode('{"corrupt":true}') } : row,
      );
      const missing = dataOf([saved]).filter((row) => row.path !== shared);
      for (const [rows, code] of [
        [corrupt, "KST_EXECUTION_UNIT_UNDECODABLE"],
        [missing, "KST_HISTORY_INTEGRITY_FAILED"],
      ] as const) {
        const live = await previewHarness(saved, [saved], false, rows);
        expect(live.publish("e1", { saved, next, transition })).toBe(true);
        expect(live.reported).toEqual([]);
        // The saved path sends no saved unit.
        expect(JSON.parse(await live.read(saved.id))).toMatchObject({ kind: "preview" });
        const answer = await live.ask("none");
        expect(answer.status).toBe(503);
        expect(await answer.json()).toMatchObject({
          revision: 1,
          kind: "refused",
          diagnostics: [{ code, fault: "system" }],
        });
      }
    });

    it("does not publish a preview whose saved record serving cannot resolve: the call's preview ends and its applied server is aborted", async () => {
      const saved = await issuedRecordFor("one");
      const next = await issuedRecordFor("two");
      const other = await issuedRecordFor("zero");
      // `other` is neither the release's record nor leased.
      const live = await previewHarness(saved, [saved, other], false);
      const calls: string[] = [];
      const sessions = createProjectSourcePreviewServerSessionsV1({
        server: {
          basis: () => ({ recordId: "saved-record", releaseImageId: "saved-image" }),
          apply: async (epoch) => {
            calls.push(`apply ${epoch}`);
            return { kind: "applied" };
          },
          abort: async (epoch) => {
            calls.push(`abort ${epoch}`);
          },
          onEnded: () => undefined,
        },
        revertClient: () => false,
        endPreview: async () => undefined,
        diagnostic: (error) => {
          throw error;
        },
      });
      const release = {} as publicationStore.BoundProjectPublication;
      const deliver = (epoch: string, interpreted: Parameters<typeof live.publish>[1]) =>
        sessions.deliver({
          epoch,
          callId: `call-${epoch}`,
          publish: () => live.publish(epoch, interpreted),
          // The candidate's own server, applied before its client publishes.
          server: {
            savedRecordId: "saved-record",
            recordId: `record-${epoch}`,
            shape: NO_PREVIEW_SHAPE,
            saved: () => release,
            material: async () => release,
          },
        });
      await expect(
        deliver("e1", {
          saved: other,
          next,
          transition: { predecessor: other.id, step: "candidate", breaks: [] },
        }),
      ).resolves.toBe("ended");
      expect(calls).toEqual(["apply e1", "abort e1"]);
      expect(live.posted).toEqual([]);
      expect(live.reported).toEqual([]);
      expect(JSON.parse(await live.read(saved.id))).toEqual({ revision: 1, kind: "saved" });
      // Against the release's own record it is delivered, and the server stays applied.
      await expect(
        deliver("e2", {
          saved,
          next,
          transition: { predecessor: saved.id, step: "candidate", breaks: [] },
        }),
      ).resolves.toBe("delivered");
      expect(calls).toEqual(["apply e1", "abort e1", "apply e2"]);
      expect(JSON.parse(await live.read(saved.id))).toMatchObject({ kind: "preview" });
    });

    it("the preview answer carries the candidate's identity table and page routes beside its successor", async () => {
      const saved = await issuedRecordFor("one");
      const next = await issuedRecordFor("two");
      const {
        gateway,
        served,
        value,
        browser,
        snapshot,
        interpreted: retention,
      } = await activeHarness();
      retention.retain(saved);
      const installed = await gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.clientState, browser.browserClientId, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "content-type": "application/json",
            ...releaseHeaders(snapshot.release),
          },
          body: installedBody(value.record.promotionCursor, snapshot.release),
        }),
      );
      expect(installed.status).toBe(200);
      const read = async () =>
        (await (
          await gateway.handle(
            clientRequest("/__karst/preview", browser.browserClientId, {
              headers: {
                ...releaseHeaders(snapshot.release),
                [INTERPRETED_HAVE_HEADER_V1]: saved.id,
              },
            }),
          )
        ).json()) as Record<string, unknown>;
      const basis = {
        head: value.record.acceptedHead,
        accepted: {
          acceptedRevisionId: value.record.acceptedRevisionId,
          acceptedRecordId: value.record.acceptedRecordId,
        },
      } as unknown as Parameters<typeof served.publishApplicationPreview>[0];
      const preview = {
        revision: 1 as const,
        kind: "preview" as const,
        epoch: "e1",
        callId: `ati1_b3:${"4".repeat(32)}`,
      };
      const interpreted = {
        saved,
        next,
        transition: { predecessor: saved.id, step: "candidate" as const, breaks: [] },
      };
      const serverIdentities = Object.freeze({
        revision: 2 as const,
        callables: [{ callableKey: "key:greet", serverReferenceId: "ref:greet.candidate" }],
        actions: [],
        queries: [
          {
            queryId: "query:notes",
            queryVersion: "query:notes.candidate",
            sourceServerReferenceId: "ref:greet.candidate",
            routerKey: "notes",
            declarationId: "query:notes:declaration",
          },
        ],
        routes: [],
        optimisticMappings: [],
      });
      const routes = {
        recordRoutes: [{ collection: "notes", path: "/notes/:id" }],
        listRoutes: [],
      };
      expect(
        served.publishApplicationPreview(basis, preview, interpreted, {
          serverIdentities,
          ...routes,
        }),
      ).toBe(true);
      const carrying = await read();
      expect(Object.keys(carrying)).toEqual(["revision", "kind", "carried", "successor"]);
      expect(carrying.carried).toEqual({ serverIdentities, ...routes });
      // The page admits the table as it admits a release manifest's, and the two route lists only
      // together.
      expect(ownPreviewResponseV1(carrying)).toMatchObject({
        kind: "preview",
        carried: { serverIdentities, ...routes },
      });
      expect(() =>
        ownPreviewResponseV1({ ...carrying, carried: { recordRoutes: routes.recordRoutes } }),
      ).toThrow(/malformed/);
      expect(() =>
        ownPreviewResponseV1({
          ...carrying,
          carried: { ...routes, listRoutes: [{ collection: "", path: "/notes" }] },
        }),
      ).toThrow(/malformed/);
      // A preview whose server is the saved one carries nothing.
      expect(
        served.publishApplicationPreview(basis, { ...preview, epoch: "e2" }, interpreted),
      ).toBe(true);
      const bare = await read();
      expect(Object.keys(bare)).toEqual(["revision", "kind", "successor"]);
      expect(ownPreviewResponseV1(bare)).toMatchObject({ kind: "preview", carried: {} });
      served.revertApplicationPreview("e2");
      expect(await read()).toEqual({ revision: 1, kind: "saved" });
    });

    it("the preview answer names the candidate's stylesheet, whose route serves its bytes only while that preview is open", async () => {
      const saved = await issuedRecordFor("one");
      const next = await issuedRecordFor("two");
      const {
        gateway,
        served,
        value,
        browser,
        snapshot,
        interpreted: retention,
      } = await activeHarness();
      retention.retain(saved);
      expect(
        (
          await gateway.handle(
            clientRequest(PROJECT_BROWSER_PATHS_V1.clientState, browser.browserClientId, {
              method: "POST",
              headers: {
                origin: ORIGIN,
                "content-type": "application/json",
                ...releaseHeaders(snapshot.release),
              },
              body: installedBody(value.record.promotionCursor, snapshot.release),
            }),
          )
        ).status,
      ).toBe(200);
      const answer = async () =>
        (await (
          await gateway.handle(
            clientRequest("/__karst/preview", browser.browserClientId, {
              headers: {
                ...releaseHeaders(snapshot.release),
                [INTERPRETED_HAVE_HEADER_V1]: saved.id,
              },
            }),
          )
        ).json()) as Record<string, unknown>;
      const styleOf = (id: string) =>
        gateway.handle(
          clientRequest(PREVIEW_STYLE_PATH_V1, browser.browserClientId, {
            headers: { ...releaseHeaders(snapshot.release), [PREVIEW_STYLE_HEADER_V1]: id },
          }),
        );
      const basis = {
        head: value.record.acceptedHead,
        accepted: {
          acceptedRevisionId: value.record.acceptedRevisionId,
          acceptedRecordId: value.record.acceptedRecordId,
        },
      } as unknown as Parameters<typeof served.publishApplicationPreview>[0];
      const preview = {
        revision: 1 as const,
        kind: "preview" as const,
        epoch: "e1",
        callId: `ati1_b3:${"4".repeat(32)}`,
      };
      const interpreted = {
        saved,
        next,
        transition: { predecessor: saved.id, step: "candidate" as const, breaks: [] },
      };
      const css = ".tracking-widest{letter-spacing:.1em}";
      const cssContentId = `b3:${"c".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
      expect(
        served.publishApplicationPreview(
          basis,
          preview,
          interpreted,
          {},
          {
            cssContentId,
            bytes: new TextEncoder().encode(css),
          },
        ),
      ).toBe(true);
      const styled = await answer();
      expect(Object.keys(styled)).toEqual(["revision", "kind", "style", "successor"]);
      expect(ownPreviewResponseV1(styled)).toMatchObject({ style: { cssContentId } });
      expect(() => ownPreviewResponseV1({ ...styled, style: { cssContentId: "b3:x" } })).toThrow(
        /malformed/,
      );
      const styleResponse = await styleOf(cssContentId);
      expect(styleResponse.status).toBe(200);
      expect(styleResponse.headers.get("content-type")).toMatch(/^text\/css/);
      expect(await styleResponse.text()).toBe(css);
      // Another id, or a request outside the preview's release, gets nothing.
      expect((await styleOf(`b3:${"d".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`)).status).toBe(404);
      expect(
        (
          await gateway.handle(
            clientRequest(PREVIEW_STYLE_PATH_V1, browser.browserClientId, {
              headers: { [PREVIEW_STYLE_HEADER_V1]: cssContentId },
            }),
          )
        ).status,
      ).toBe(409);
      // A next preview whose CSS is the release's carries no style; its bytes are gone.
      expect(
        served.publishApplicationPreview(basis, { ...preview, epoch: "e2" }, interpreted),
      ).toBe(true);
      expect(Object.keys(await answer())).toEqual(["revision", "kind", "successor"]);
      expect((await styleOf(cssContentId)).status).toBe(404);
      // A revert drops them too.
      expect(
        served.publishApplicationPreview(
          basis,
          { ...preview, epoch: "e3" },
          interpreted,
          {},
          { cssContentId, bytes: new TextEncoder().encode(css) },
        ),
      ).toBe(true);
      expect((await styleOf(cssContentId)).status).toBe(200);
      served.revertApplicationPreview("e3");
      expect((await styleOf(cssContentId)).status).toBe(404);
    });

    // Element facts name the served unit as local preview slots.
    it("names the unit the active release issued for a module path, only at the basis it serves", async () => {
      const served = await issuedRecordFor("one");
      const value = fixture(0, false, {
        clientData: dataOf([served]),
        interpretedRecord: served.id,
      });
      const live = harness([value]);
      const retention = live.interpreted;
      await live.served.reopen(value.request, { record: value.record });
      const basis = {
        head: value.record.acceptedHead,
        accepted: {
          acceptedRevisionId: value.record.acceptedRevisionId,
          acceptedRecordId: value.record.acceptedRecordId,
        },
      } as unknown as Parameters<typeof live.served.servedUnit>[0];
      const unitId = unitOf(served, "app/view.tsx");
      const view = {
        unitId,
        moduleId: decodeNfUnitV1(served.units.get(unitId)!, { verify: "stored" }).unit.moduleId,
      };
      // Unretained: the unit is read from the publication and verified.
      expect(live.served.servedUnit(basis, "app/view.tsx")).toEqual(view);
      // Built here, the record carries its module ids: equal to the decoded unit's, and read
      // without decoding (the retained bytes below would not decode).
      expect(served.moduleIds?.get(unitId)).toBe(view.moduleId);
      const release = retention.retain({
        ...served,
        units: new Map(
          [...(served.units as ReadonlyMap<string, Uint8Array>)].map(([id, bytes]) => [
            id,
            id === unitId ? new Uint8Array([0]) : bytes,
          ]),
        ),
      });
      expect(live.served.servedUnit(basis, "app/view.tsx")).toEqual(view);
      release();
      expect(live.served.servedUnit(basis, "app/other.tsx")).toBeUndefined();
      // Another accepted revision is not the one this release serves.
      expect(
        live.served.servedUnit(
          {
            ...basis,
            accepted: { ...basis.accepted, acceptedRecordId: `aprr3_b3:${"9".repeat(32)}` },
          },
          "app/view.tsx",
        ),
      ).toBeUndefined();
      // A release whose client revision names no interpreted record issued no unit.
      const compiled = await activeHarness();
      expect(
        compiled.served.servedUnit(
          {
            head: compiled.value.record.acceptedHead,
            accepted: {
              acceptedRevisionId: compiled.value.record.acceptedRevisionId,
              acceptedRecordId: compiled.value.record.acceptedRecordId,
            },
          } as unknown as typeof basis,
          "app/view.tsx",
        ),
      ).toBeUndefined();
    });
  });

  it("selects one immutable publication and returns all five exact release headers", async () => {
    const { gateway, value, snapshot, snapshotResponse } = await activeHarness();
    const headers = releaseHeaders(snapshot.release);
    expect(snapshotResponse.headers.get(PROJECT_BROWSER_PUBLICATION_HEADER)).toBe(
      value.record.browserRelease.publicationRef,
    );
    expect(snapshotResponse.headers.get(PROJECT_BROWSER_REVISION_HEADER)).toBe(
      value.revision.digest,
    );
    expect(snapshotResponse.headers.get(PROJECT_BROWSER_STYLESHEET_HEADER)).toBe(
      value.stylesheet.digest,
    );
    const html = await (await gateway.handle(browserRequest("/"))).text();
    const module = value.publication.material.files.find((file) => file.role === "client-module")!;
    expect(html).toContain(`<link rel="modulepreload" href="${module.servedPath}">`);
    expect(html.indexOf('rel="modulepreload"')).toBeLessThan(html.indexOf('type="module"'));
    // The selected release's stylesheet styles the first paint, before the release installs.
    expect(html).toContain(
      `<link rel="stylesheet" data-release-stylesheet href="${snapshot.release.stylesheet.path}">`,
    );
    const revision = await gateway.handle(browserRequest(value.revision.servedPath, { headers }));
    expect(await revision.text()).toBe(value.revision.content);
    expect(revision.headers.get("cache-control")).toBe("no-store");
    const stylesheet = await gateway.handle(browserRequest(value.stylesheet.servedPath));
    expect(await stylesheet.text()).toBe(value.stylesheet.content);
    expect(stylesheet.headers.get("content-type")).toBe("text/css");
    expect(stylesheet.headers.get("cache-control")).toContain("immutable");
  });

  it("records only an exact current-release diagnostic and exposes it through the gateway", async () => {
    const first = fixture(0);
    const second = fixture(1);
    const live = harness([first, second]);
    await live.served.reopen(first.request, { record: first.record });
    const browser = await bootstrap(live.gateway);
    const firstSnapshot = await live.gateway.handle(
      clientRequest("/__karst/project/snapshot", browser.browserClientId),
    );
    const firstRelease = ((await firstSnapshot.json()) as { release: ProjectBrowserReleaseV1 })
      .release;
    await live.served.reopen(second.request, { record: second.record });
    const currentSnapshot = await live.gateway.handle(
      clientRequest("/__karst/project/snapshot", browser.browserClientId),
    );
    const currentRelease = ((await currentSnapshot.json()) as { release: ProjectBrowserReleaseV1 })
      .release;
    const diagnostic = {
      code: "KST_SIGNAL_STATE_REINITIALIZED",
      fault: "user" as const,
      message: "runtime signal continuity reset",
      params: { totalResets: "1", resets: ["app.tsx/s0|ambiguous-origin"] },
    };
    const requestDiagnostic = (release: ProjectBrowserReleaseV1, body: unknown) =>
      live.gateway.handle(
        clientRequest(PROJECT_BROWSER_DIAGNOSTIC_PATH, browser.browserClientId, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "content-type": "application/json",
            ...releaseHeaders(release),
          },
          body: JSON.stringify(body),
        }),
      );

    expect((await requestDiagnostic(firstRelease, diagnostic)).status).toBe(409);
    const accepted = await requestDiagnostic(currentRelease, diagnostic);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ revision: 1, kind: "recorded" });
    expect(live.gateway.diagnostics).toEqual([diagnostic]);

    const wrongRelease = {
      ...currentRelease,
      versionId: `b3:${"9".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
    };
    expect((await requestDiagnostic(wrongRelease, diagnostic)).status).toBe(409);
    expect(
      (await requestDiagnostic(currentRelease, { ...diagnostic, code: "not-a-code" })).status,
    ).toBe(400);
    expect(live.gateway.diagnostics).toEqual([diagnostic]);
  });

  it.each(["/_server/data/sha256%3Amanaged-action?trace=exact", "/_server/query-refresh"])(
    "forwards %s only for a browser carrying the exact active release",
    async (path) => {
      const value = fixture(0);
      const forwarded: Array<{ record: ProjectPromotionRecord; request: Request }> = [];
      const live = harness([value], ORIGIN, {
        async forward(record, request) {
          forwarded.push({ record, request });
          return Response.json(
            { saved: true },
            {
              headers: {
                "x-server-function-format": "8",
                "x-karst-invocation-id": "invocation-1",
              },
            },
          );
        },
      });
      await live.served.reopen(value.request, { record: value.record });
      const browser = await bootstrap(live.gateway);
      const snapshotResponse = await live.gateway.handle(
        clientRequest("/__karst/project/snapshot", browser.browserClientId),
      );
      const snapshot = (await snapshotResponse.json()) as { release: ProjectBrowserReleaseV1 };
      const init = {
        method: "POST",
        headers: {
          ...releaseHeaders(snapshot.release),
          "content-type": "application/json",
          "x-server-function-format": "8",
        },
        body: "[]",
      } satisfies RequestInit;

      expect((await live.gateway.handle(browserRequest(path, init))).status).toBe(403);
      expect(
        (
          await live.gateway.handle(
            clientRequest(path, browser.browserClientId, {
              ...init,
              headers: {
                ...init.headers,
                [PROJECT_BROWSER_VERSION_HEADER]: `b3:${"9".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
              },
            }),
          )
        ).status,
      ).toBe(409);
      const response = await live.gateway.handle(
        clientRequest(path, browser.browserClientId, init),
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ saved: true });
      expect(response.headers.get("x-karst-invocation-id")).toBe("invocation-1");
      expect(forwarded).toHaveLength(1);
      expect(forwarded[0]!.record).toEqual(value.record);
      expect(new URL(forwarded[0]!.request.url).pathname).toBe(new URL(path, ORIGIN).pathname);
      live.served.closeAdmissions();
      expect(
        (await live.gateway.handle(clientRequest(path, browser.browserClientId, init))).status,
      ).toBe(503);
      expect(forwarded).toHaveLength(1);
    },
  );

  it("refuses a page's server call under the release a promotion replaced as KST_IMAGE_TRANSITION_PENDING before acceptance, not as an unknown outcome", async () => {
    // A page clicks between the gateway's promotion and its own install of the successor: its
    // call still carries the predecessor's release.
    const first = fixture(0);
    const second = fixture(1);
    const forwarded: Request[] = [];
    const live = harness([first, second], ORIGIN, {
      async forward(_record, request) {
        forwarded.push(request);
        return Response.json({ saved: true }, { headers: { "x-server-function-format": "8" } });
      },
    });
    await live.served.reopen(first.request, { record: first.record });
    const browser = await bootstrap(live.gateway);
    const page = createProjectBrowserTransport({
      bootstrap: browser,
      fetch: ((path: string | URL, init?: RequestInit) => {
        const url = new URL(path, ORIGIN);
        return live.gateway.handle(browserRequest(`${url.pathname}${url.search}`, init));
      }) as typeof fetch,
    });
    const predecessor = (await page.requestSnapshot()).release;
    await live.served.reopen(second.request, { record: second.record });

    const accepted = await page.invocationFor(predecessor).acceptServerReference!({
      serverReferenceId: "sha256:echo",
      args: ["c"],
      signal: new AbortController().signal,
    });
    expect(accepted).toMatchObject({
      ok: false,
      code: "KST_IMAGE_TRANSITION_PENDING",
      fault: "system",
      repair: { id: "retry-after", params: { reason: "transition-pending" } },
    });
    // A correlated call's earlier send may have run: its outcome stays open.
    const correlated = await live.gateway.handle(
      clientRequest("/_server/data/sha256%3Aecho", browser.browserClientId, {
        method: "POST",
        headers: {
          ...releaseHeaders(predecessor),
          "content-type": "application/json",
          "x-server-function-format": "8",
          "x-karst-submission-correlation": "token",
        },
        body: '["c"]',
      }),
    );
    expect(correlated.status).toBe(409);
    expect(correlated.headers.get("x-karst-correlation-state")).toBe("unknown");
    expect(forwarded).toEqual([]);
  });

  it("holds a page call whose host refused the connection until the next host is bound, then sends it once to that host", async () => {
    const value = fixture(0);
    // A lost host relaunched on the served release: the same release, a new lifecycle binding.
    const lifecycle = Object.freeze({
      ...value.record.lifecycle,
      generation: value.record.lifecycle.generation + 1,
      manifestDigest: digest(enc.encode("relaunched-manifest")),
    });
    const relaunched = Object.freeze({
      ...value.record,
      promotionCursor: Object.freeze({ epoch: "project-epoch", seq: 1 }),
      lifecycle,
    }) as ProjectPromotionRecord;
    const relaunchedRequest: ProjectBrowserReopenRequest = Object.freeze({
      ...value.request,
      promotionCursor: relaunched.promotionCursor,
      lifecycle: Object.freeze({
        generation: lifecycle.generation,
        manifestDigest: lifecycle.manifestDigest,
        readinessDigest: lifecycle.readinessDigest,
      }),
    });
    const failure = (code: string) =>
      new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) });
    /** The forward failure of each record whose host is gone, by promotion. */
    const lost = new Map<number, string>([[value.record.promotionCursor.seq, "ECONNREFUSED"]]);
    const sent: Array<{ record: ProjectPromotionRecord; body: string }> = [];
    const live = harness([value], ORIGIN, {
      async forward(record, request) {
        sent.push({ record, body: await request.text() });
        const code = lost.get(record.promotionCursor.seq);
        if (code !== undefined) throw failure(code);
        return Response.json({ saved: true }, { headers: { "x-server-function-format": "8" } });
      },
    });
    await live.served.reopen(value.request, { record: value.record });
    const browser = await bootstrap(live.gateway);
    const snapshotResponse = await live.gateway.handle(
      clientRequest("/__karst/project/snapshot", browser.browserClientId),
    );
    const snapshot = (await snapshotResponse.json()) as { release: ProjectBrowserReleaseV1 };
    const call = () =>
      live.gateway.handle(
        clientRequest("/_server/data/sha256%3Aadd-note", browser.browserClientId, {
          method: "POST",
          headers: {
            ...releaseHeaders(snapshot.release),
            "content-type": "application/json",
            "x-server-function-format": "8",
          },
          body: '["a note"]',
        }),
      );

    const held = call();
    let answered = false;
    void held.then(() => (answered = true));
    await expect.poll(() => sent.length).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(answered).toBe(false);
    await live.served.reopen(relaunchedRequest, { record: relaunched });
    const response = await held;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ saved: true });
    expect(sent).toEqual([
      { record: value.record, body: '["a note"]' },
      { record: relaunched, body: '["a note"]' },
    ]);

    // A failure after the connection opened may have reached the host: it is never sent again.
    lost.set(relaunched.promotionCursor.seq, "ECONNRESET");
    sent.length = 0;
    await expect(call()).rejects.toThrow("fetch failed");
    expect(sent).toEqual([{ record: relaunched, body: '["a note"]' }]);
  });

  it("serves project storage without release headers and requires same-origin writes", async () => {
    const value = fixture(0);
    const forwarded: Request[] = [];
    const live = harness([value], ORIGIN, {
      async forward(_record, request) {
        forwarded.push(request);
        return new Response("bytes");
      },
    });
    await live.served.reopen(value.request, { record: value.record });
    const path = `/storage/${"a".repeat(64)}`;
    expect((await live.gateway.handle(browserRequest(path))).status).toBe(200);
    expect((await live.gateway.handle(browserRequest("/storage", { method: "POST" }))).status).toBe(
      403,
    );
    expect(
      (
        await live.gateway.handle(
          browserRequest("/storage", {
            method: "POST",
            headers: { origin: "https://foreign.invalid" },
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await live.gateway.handle(
          browserRequest("/storage", {
            method: "POST",
            headers: { origin: ORIGIN, "x-karst-grant": "grant" },
            body: "bytes",
          }),
        )
      ).status,
    ).toBe(200);
    expect(forwarded).toHaveLength(2);
    expect(forwarded[1]!.headers.get("x-karst-grant")).toBe("grant");
    live.served.closeAdmissions();
    expect((await live.gateway.handle(browserRequest(path))).status).toBe(503);
  });

  it("preserves storage HEAD file size through the HTTP listener and application forwarder", async () => {
    const value = fixture(0);
    const port = await reserveLoopbackPort();
    const origin = `http://127.0.0.1:${port}`;
    const bytes = value.assetBytes;
    const methods: string[] = [];
    const upstream = createServer((incoming, outgoing) => {
      methods.push(incoming.method!);
      outgoing.writeHead(200, {
        "content-length": String(bytes.byteLength),
        "x-karst-storage-content-type": "image/png",
        "cache-control": "private,no-store",
      });
      outgoing.end(incoming.method === "HEAD" ? undefined : bytes);
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const address = upstream.address();
    if (address === null || typeof address === "string") throw new Error("upstream bind failed");
    const authority = createLocalProcessProjectBrowserApplicationAuthority({
      fetch: (input, init) =>
        fetch(
          `http://127.0.0.1:${address.port}${new URL(input instanceof Request ? input.url : input).pathname}`,
          init,
        ),
    });
    const live = harness([value], origin, authority);
    await live.served.reopen(value.request, { record: value.record });
    const service = await startProjectBrowserService({ gateway: live.gateway, port });
    try {
      const blob = { ref: `sha256-${"a".repeat(64)}` };
      const runtime = createHttpStorageRuntime({
        fetch: (path, init) => fetch(`${origin}${path}`, init),
      });
      await expect(
        runtime.metadata({ blob, signal: new AbortController().signal }),
      ).resolves.toEqual({
        contentType: "image/png",
        sizeBytes: bytes.byteLength,
        cache: "private-no-store",
        url: `/storage/${blob.ref}`,
      });
      expect(methods).toEqual(["HEAD"]);
      const head = await fetch(`${origin}/storage/${blob.ref}`, { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(head.headers.get("content-length")).toBe(String(bytes.byteLength));
      expect(head.body).toBeNull();
      const get = await authority.forward(
        value.record,
        new Request(`${origin}/storage/${blob.ref}`),
      );
      expect(get.headers.get("content-length")).toBeNull();
      expect(new Uint8Array(await get.arrayBuffer())).toEqual(bytes);
    } finally {
      await service.close();
      await new Promise<void>((resolve, reject) =>
        upstream.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it.each(["fixed-length", "chunked"])(
    "streams %s storage uploads above 32 KiB through the HTTP listener and application forwarder",
    async (framing) => {
      const value = fixture(0);
      const port = await reserveLoopbackPort();
      const origin = `http://127.0.0.1:${port}`;
      const bytes = new Uint8Array(100_000).fill(37);
      const upstream = createServer((incoming, outgoing) => {
        const chunks: Buffer[] = [];
        incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
        incoming.on("end", () => {
          outgoing.writeHead(200, { "content-type": "application/octet-stream" });
          outgoing.end(Buffer.concat(chunks));
        });
      });
      await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
      const address = upstream.address();
      if (address === null || typeof address === "string") throw new Error("upstream bind failed");
      const authority = createLocalProcessProjectBrowserApplicationAuthority({
        fetch: (input, init) =>
          fetch(
            `http://127.0.0.1:${address.port}${new URL(input instanceof Request ? input.url : input).pathname}`,
            init,
          ),
      });
      const live = harness([value], origin, authority);
      await live.served.reopen(value.request, { record: value.record });
      const service = await startProjectBrowserService({ gateway: live.gateway, port });
      try {
        const response = await fetch(`${origin}/storage`, {
          method: "POST",
          headers: { origin, "x-karst-grant": "grant" },
          ...(framing === "fixed-length"
            ? { body: bytes }
            : {
                body: new ReadableStream<Uint8Array>({
                  start(controller) {
                    controller.enqueue(bytes);
                    controller.close();
                  },
                }),
                duplex: "half" as const,
              }),
        });
        expect(response.status).toBe(200);
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
        const other = await fetch(`${origin}/storage/unknown-endpoint`, {
          method: "POST",
          headers: { origin },
          body: bytes,
        });
        expect(other.status).toBe(413);
      } finally {
        await service.close();
        await new Promise<void>((resolve, reject) =>
          upstream.close((error) => (error ? reject(error) : resolve())),
        );
      }
    },
  );

  it("refuses fixed production assets and every file absent from the active promotion binding", async () => {
    const { gateway, value } = await activeHarness();
    expect((await gateway.handle(browserRequest(value.excluded.servedPath))).status).toBe(404);
    expect((await gateway.handle(browserRequest("/m/b3-forged.js"))).status).toBe(404);
    const wrong = new Headers(releaseHeaders((await activeHarness(fixture(1))).snapshot.release));
    expect(
      (await gateway.handle(browserRequest(value.revision.servedPath, { headers: wrong }))).status,
    ).toBe(409);
  });

  it("carries each record's known host public environment in the bootstrap, its release events and snapshots; `{}` when empty, omitted when unknown", async () => {
    const value = fixture(0, false, {
      publicEnvironment: { PUBLIC_DOCS_URL: "https://docs.example" },
    });
    const relaunched = fixture(1, false, {
      publicEnvironment: { PUBLIC_DOCS_URL: "https://edited.example" },
    });
    // A launch without `PUBLIC_` names: known, and carried as `{}`.
    const empty = fixture(2, false, { publicEnvironment: {} });
    // The host child was gone when the record was promoted: the values are unknown.
    const unknown = fixture(3, false, { publicEnvironment: null });
    const live = harness([value, relaunched, empty, unknown]);
    // A page opened while the project is still starting: its document cannot know the values, so
    // the first release event must carry them.
    const waiting = await bootstrap(live.gateway);
    expect(waiting).not.toHaveProperty("publicEnvironment");
    const feed = await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_PATHS_V1.events, waiting.browserClientId, {
        headers: { accept: "text/event-stream" },
      }),
    );
    const reader = feed.body!.getReader();
    const nextRelease = async () => {
      const frame = new TextDecoder().decode((await reader.read()).value);
      const event = /^id: ([^\n]+)\nevent: release\ndata: ([^\n]+)\n\n$/u.exec(frame);
      if (event === null) throw new Error(frame);
      return ownProjectBrowserReleaseEventV1({ ...JSON.parse(event[2]!), eventId: event[1] });
    };
    const snapshotOf = async (clientId: string) =>
      ownProjectBrowserSnapshotV1(
        await (
          await live.gateway.handle(clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, clientId))
        ).json(),
      );
    await live.served.reopen(value.request, { record: value.record });
    expect((await nextRelease()).publicEnvironment).toEqual({
      PUBLIC_DOCS_URL: "https://docs.example",
    });
    expect((await snapshotOf(waiting.browserClientId)).publicEnvironment).toEqual({
      PUBLIC_DOCS_URL: "https://docs.example",
    });
    expect((await bootstrap(live.gateway)).publicEnvironment).toEqual({
      PUBLIC_DOCS_URL: "https://docs.example",
    });
    // A successor served by a host launched with an edited `.env`: its broadcast carries the new values.
    await live.served.reopen(relaunched.request, { record: relaunched.record });
    expect((await nextRelease()).publicEnvironment).toEqual({
      PUBLIC_DOCS_URL: "https://edited.example",
    });
    await live.served.reopen(empty.request, { record: empty.record });
    expect((await nextRelease()).publicEnvironment).toEqual({});
    expect((await bootstrap(live.gateway)).publicEnvironment).toEqual({});
    expect((await snapshotOf(waiting.browserClientId)).publicEnvironment).toEqual({});
    // Unknown values: the event, the document, the snapshot and a replayed event omit the member.
    await live.served.reopen(unknown.request, { record: unknown.record });
    expect(await nextRelease()).not.toHaveProperty("publicEnvironment");
    expect(await bootstrap(live.gateway)).not.toHaveProperty("publicEnvironment");
    expect(await snapshotOf(waiting.browserClientId)).not.toHaveProperty("publicEnvironment");
    await reader.cancel();
    const replay = await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_PATHS_V1.events, waiting.browserClientId, {
        headers: { accept: "text/event-stream" },
      }),
    );
    const replayed = new TextDecoder().decode((await replay.body!.getReader().read()).value);
    const data = /\ndata: ([^\n]+)\n\n$/u.exec(replayed);
    expect(data).not.toBeNull();
    expect(JSON.parse(data![1]!)).not.toHaveProperty("publicEnvironment");
    await replay.body!.cancel().catch(() => undefined);
  });

  it("serves the bootstrap document for a page load of a client route", async () => {
    // BUG-020: a direct load of a declared route such as /team was a 404.
    const { gateway, value } = await activeHarness();
    const page = (path: string) =>
      browserRequest(path, { headers: { "sec-fetch-dest": "document" } });
    const deepLink = await gateway.handle(page("/team/7?tab=open"));
    expect(deepLink.status).toBe(200);
    expect(deepLink.headers.get("cache-control")).toBe("no-store");
    expect(await deepLink.text()).toContain("/__karst/project/shell/");
    expect((await gateway.handle(page(value.image.servedPath))).headers.get("content-type")).toBe(
      "image/png",
    );
    expect((await gateway.handle(page("/__karst/unknown"))).status).toBe(404);
    expect(
      (await gateway.handle(browserRequest("/team", { headers: { "sec-fetch-dest": "script" } })))
        .status,
    ).toBe(404);
    expect(
      (await gateway.handle(browserRequest("/team", { headers: { accept: "text/html" } }))).status,
    ).toBe(200);
  });

  it("answers the sign-in view and accounts commands 404 with auth disabled, which the catalog's auth composites read as no auth", async () => {
    const { gateway } = await activeHarness();
    const view = await gateway.handle(browserRequest("/__karst/auth/sign-in-view"));
    expect([view.status, await view.text()]).toEqual([404, "project-artifact-refused"]);
    const accounts = await gateway.handle(
      browserRequest("/__karst/accounts/commands", {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ kind: "status" }),
      }),
    );
    expect(accounts.status).toBe(404);
  });

  it("serves immutable retained debug maps and exact source bytes after the release changes", async () => {
    const source = enc.encode("// accepted A\r\nexport const snow = '雪';\n");
    const sourceId = digest(source);
    const sourcePath = `/m/debug/p-${encodeURIComponent(".")}/sources/${sourceId.replace(":", "-")}/src/App%20one.tsx`;
    const mapBytes = enc.encode(
      JSON.stringify({ version: 3, sources: ["./sources/accepted"], names: [], mappings: "AAAA" }),
    );
    const mapId = digest(mapBytes);
    const mapPath = `/m/debug/p-${encodeURIComponent(".")}/${mapId.replace(":", "-")}.map`;
    // A server piece at a debug-shaped path, even with its digest listed, is never served.
    const piece = enc.encode("export const serverOnly = 1;\n");
    const piecePath = `/m/debug/p-${encodeURIComponent(".")}/${digest(piece).replace(":", "-")}.map`;
    const a = fixture(0, false, {
      clientData: [
        { path: sourcePath, role: "client-debug", bytes: source },
        { path: mapPath, role: "client-debug", bytes: mapBytes },
        { path: piecePath, role: "server-piece", bytes: piece },
      ],
    });
    const b = fixture(1);
    const live = harness([a, b]);
    await live.served.reopen(a.request, { record: a.record });
    await live.served.reopen(b.request, { record: b.record });
    for (const [path, bytes] of [
      [sourcePath, source],
      [mapPath, mapBytes],
    ] as const) {
      const response = await live.gateway.handle(browserRequest(path));
      expect(response.status).toBe(200);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
      expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(response.headers.get("content-type")).toBe(
        path === sourcePath ? "text/plain; charset=utf-8" : "application/json",
      );
    }
    expect((await live.gateway.handle(browserRequest(piecePath))).status).toBe(404);
    const head = await live.gateway.handle(browserRequest(sourcePath, { method: "HEAD" }));
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(source.byteLength));
    expect(await head.text()).toBe("");
    expect((await live.gateway.handle(browserRequest(mapPath, { method: "POST" }))).status).toBe(
      405,
    );
    expect((await live.gateway.handle(browserRequest(`${mapPath}.missing`))).status).toBe(404);
    expect(
      (
        await live.gateway.handle(
          browserRequest(mapPath, { headers: { origin: "https://foreign.invalid" } }),
        )
      ).status,
    ).toBe(403);
    expect((await live.gateway.handle(browserRequest(a.excluded.servedPath))).status).toBe(404);
    // Once A leaves retention its debug files answer nothing.
    for (let seq = 2; live.served.retainedRecordAt(a.record) !== null; seq += 1) {
      expect(seq).toBeLessThan(12);
      const next = fixture(seq);
      await live.served.reopen(next.request, { record: next.record });
    }
    expect((await live.gateway.handle(browserRequest(mapPath))).status).toBe(404);
    expect((await live.gateway.handle(browserRequest(sourcePath))).status).toBe(404);
    live.served.closeAdmissions();
  });

  it("serves a superseded release's content-addressed files while the feed can still deliver it", async () => {
    // BUGS #6618: a busy page takes release B's event after C was promoted. B's stylesheet and
    // modules must still answer, or the page holds B and C no longer follows its image.
    const a = fixture(0);
    const b = fixture(1);
    const c = fixture(2);
    const live = harness([a, b, c]);
    await live.served.reopen(a.request, { record: a.record });
    await live.served.reopen(b.request, { record: b.record });
    await live.served.reopen(c.request, { record: c.record });
    for (const file of [b.stylesheet, b.module]) {
      const response = await live.gateway.handle(browserRequest(file.servedPath));
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(file.content);
      expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    }
    // A stable path still answers only from the active release.
    const stale = new Headers(releaseHeaders(releaseOf(b)));
    expect(
      (await live.gateway.handle(browserRequest(b.revision.servedPath, { headers: stale }))).status,
    ).toBe(409);
    // Once B leaves the feed's window its files answer nothing.
    for (let seq = 3; live.served.retainedRecordAt(b.record) !== null; seq += 1) {
      expect(seq).toBeLessThan(12);
      const next = fixture(seq);
      await live.served.reopen(next.request, { record: next.record });
    }
    expect((await live.gateway.handle(browserRequest(b.stylesheet.servedPath))).status).toBe(404);
    live.served.closeAdmissions();
  });

  it("resynchronizes a browser of an earlier service start onto the new epoch", async () => {
    const value = fixture(0);
    const restarted = {
      ...value.record,
      promotionCursor: { epoch: "restart-epoch", seq: 0 },
    } as ProjectPromotionRecord;
    const ids: `pbc1_${string}`[] = [`pbc1_${"1".repeat(32)}`, `pbc1_${"2".repeat(32)}`];
    const live = harness([value], ORIGIN, undefined, undefined, undefined, undefined, undefined, {
      mintClientId: () => ids.shift()!,
    });
    await live.served.reopen(value.request, { record: value.record });
    const before = await bootstrap(live.gateway);
    live.served.reset();
    await live.served.reopen(projectBrowserReopenRequest(restarted), { record: restarted });
    // The record carries its publication; nothing reads it from a store.
    expect(live.gateway.activeRecord?.publication).toEqual(value.publication);
    // The earlier start's client is unknown; its page bootstraps again onto the new epoch.
    expect(
      (
        await live.gateway.handle(
          clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, before.browserClientId),
        )
      ).status,
    ).toBe(403);
    const after = await bootstrap(live.gateway);
    const snapshot = await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, after.browserClientId),
    );
    expect((await snapshot.json()).cursor).toEqual(restarted.promotionCursor);
    live.served.closeAdmissions();
  });

  it("serves exact promoted binary assets at their retained public routes", async () => {
    const { gateway, value } = await activeHarness();
    const response = await gateway.handle(browserRequest(value.image.servedPath));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(value.assetBytes);
    const head = await gateway.handle(browserRequest(value.image.servedPath, { method: "HEAD" }));
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(value.assetBytes.byteLength));
    expect(await head.text()).toBe("");
  });

  it("serves each public asset type with its media type, text types in UTF-8", async () => {
    const types = {
      "public/a.png": "image/png",
      "public/a.jpg": "image/jpeg",
      "public/a.gif": "image/gif",
      "public/a.webp": "image/webp",
      "public/a.avif": "image/avif",
      "public/a.ico": "image/vnd.microsoft.icon",
      "public/a.svg": "image/svg+xml; charset=utf-8",
      "public/a.woff": "font/woff",
      "public/a.woff2": "font/woff2",
      "public/a.ogg": "audio/ogg",
      "public/a.opus": "audio/ogg",
      "public/a.mp3": "audio/mpeg",
      "public/a.wav": "audio/wav",
      "public/a.m4a": "audio/mp4",
      "public/a.aac": "audio/aac",
      "public/a.flac": "audio/flac",
      "public/a.weba": "audio/webm",
      "public/a.json": "application/json; charset=utf-8",
      "public/a.txt": "text/plain; charset=utf-8",
      "public/a.csv": "text/csv; charset=utf-8",
      "public/a.xml": "application/xml; charset=utf-8",
      "public/models/a.obj": "model/obj; charset=utf-8",
      "public/models/a.mtl": "model/mtl; charset=utf-8",
      "public/models/a.gltf": "model/gltf+json; charset=utf-8",
      "public/models/a.glb": "model/gltf-binary",
    };
    const value = fixture(0, false, {
      // The admitted type is the served one without its charset.
      publicAssets: Object.entries(types).map(([path, type]) => ({
        path,
        mimeType: type.split(";")[0]!,
      })),
    });
    const { gateway } = await activeHarness(value);
    const served = await Promise.all(
      Object.keys(types).map(async (path) => {
        const response = await gateway.handle(browserRequest(`/${path.slice("public/".length)}`));
        return [path, `${response.status} ${response.headers.get("content-type")}`] as const;
      }),
    );
    expect(Object.fromEntries(served)).toEqual(
      Object.fromEntries(Object.entries(types).map(([path, type]) => [path, `200 ${type}`])),
    );
  });

  it("issues cursors per browser and admits installed state only for the exact latest release", async () => {
    const value = fixture(0);
    const live = harness([value]);
    await live.served.reopen(value.request, { record: value.record });
    const browser = await bootstrap(live.gateway);
    const release = (await activeHarness(value)).snapshot.release;
    const state = {
      revision: 1,
      kind: "installed",
      cursor: value.record.promotionCursor,
      projectId: release.projectId,
      versionId: release.versionId,
    };
    const requestState = JSON.stringify(state);
    const stateHeaders = { "content-type": "application/json", ...releaseHeaders(release) };
    const missingOrigin = await live.gateway.handle(
      clientRequest("/__karst/project/client-state", browser.browserClientId, {
        method: "POST",
        headers: stateHeaders,
        body: requestState,
      }),
    );
    expect(missingOrigin.status).toBe(403);
    const wrongOrigin = await live.gateway.handle(
      clientRequest("/__karst/project/client-state", browser.browserClientId, {
        method: "POST",
        headers: { ...stateHeaders, origin: "http://example.test" },
        body: requestState,
      }),
    );
    expect(wrongOrigin.status).toBe(403);
    const before = await live.gateway.handle(
      clientRequest("/__karst/project/client-state", browser.browserClientId, {
        method: "POST",
        headers: { ...stateHeaders, origin: ORIGIN },
        body: requestState,
      }),
    );
    expect((await before.json()).kind).toBe("client-syncing");
    await live.gateway.handle(clientRequest("/__karst/project/snapshot", browser.browserClientId));
    const installed = await live.gateway.handle(
      clientRequest("/__karst/project/client-state", browser.browserClientId, {
        method: "POST",
        headers: { ...stateHeaders, origin: ORIGIN },
        body: requestState,
      }),
    );
    expect((await installed.json()).kind).toBe("installed-eligible");
  });

  it("reports a browser's held candidate and retained predecessor separately from publication", async () => {
    const predecessor = fixture(0);
    const failed = fixture(1);
    const recovered = fixture(2);
    const events: ProjectActivityEventV1[] = [];
    const live = harness(
      [predecessor, failed, recovered],
      ORIGIN,
      undefined,
      undefined,
      (event) => {
        events.push(event);
      },
    );
    const state = async (
      clientId: string,
      value: ReturnType<typeof fixture>,
      kind: "installed" | "held" | "reloading",
      runningVersionId?: string,
      detail: Record<string, string | boolean> = {},
    ) => {
      const release = releaseOf(value);
      const cursor = value.record.promotionCursor;
      return live.gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.clientState, clientId, {
          method: "POST",
          headers: {
            ...releaseHeaders(release),
            origin: ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            revision: 1,
            kind,
            cursor,
            projectId: release.projectId,
            versionId: release.versionId,
            ...(runningVersionId === undefined ? {} : { runningVersionId }),
            ...detail,
          }),
        }),
      );
    };
    await live.served.reopen(predecessor.request, { record: predecessor.record });
    const browser = await bootstrap(live.gateway);
    await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, browser.browserClientId),
    );
    expect(
      (await (await state(browser.browserClientId, predecessor, "installed")).json()).kind,
    ).toBe("installed-eligible");
    await live.served.reopen(failed.request, { record: failed.record });
    await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, browser.browserClientId),
    );
    expect(
      (
        await (
          await state(
            browser.browserClientId,
            failed,
            "held",
            predecessor.record.browserRelease.versionId,
          )
        ).json()
      ).kind,
    ).toBe("client-held");
    expect(live.gateway.activeRecord?.browserRelease.versionId).toBe(
      failed.record.browserRelease.versionId,
    );
    expect(events.filter((event) => event.kind === "browser-client-state")).toEqual([
      {
        kind: "browser-client-state",
        browserClientId: browser.browserClientId,
        projectId: PROJECT_ID,
        candidateVersionId: predecessor.record.browserRelease.versionId,
        cursor: predecessor.record.promotionCursor,
        outcome: "installed",
        runningVersionId: predecessor.record.browserRelease.versionId,
        attached: true,
        issuedToInstalledMs: expect.any(Number),
      },
      {
        kind: "browser-client-state",
        browserClientId: browser.browserClientId,
        projectId: PROJECT_ID,
        candidateVersionId: failed.record.browserRelease.versionId,
        cursor: failed.record.promotionCursor,
        outcome: "held",
        runningVersionId: predecessor.record.browserRelease.versionId,
      },
    ]);
    await live.served.reopen(recovered.request, { record: recovered.record });
    await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, browser.browserClientId),
    );
    expect((await (await state(browser.browserClientId, recovered, "installed")).json()).kind).toBe(
      "installed-eligible",
    );
    const update = events.filter((event) => event.kind === "browser-client-state").at(-1);
    expect(update).toMatchObject({
      candidateVersionId: recovered.record.browserRelease.versionId,
      outcome: "installed",
      runningVersionId: recovered.record.browserRelease.versionId,
    });
    // The same browser's second install updates it in place; it is not a new attachment.
    expect(update).not.toHaveProperty("attached");
    // A document replaced to install a release reports `reloading`; its replacement names it. One
    // a stop during an unsaved preview step caused is marked `preview`.
    for (const detail of [
      { reason: "library-changed" },
      { reason: "application-stopped", preview: true },
    ] as Record<string, string | boolean>[])
      expect(
        (
          await (
            await state(browser.browserClientId, recovered, "reloading", undefined, detail)
          ).json()
        ).kind,
      ).toBe("client-held");
    const replacement = await bootstrap(live.gateway);
    await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, replacement.browserClientId),
    );
    expect(
      (
        await (
          await state(replacement.browserClientId, recovered, "installed", undefined, {
            reloadedFrom: browser.browserClientId,
          })
        ).json()
      ).kind,
    ).toBe("installed-eligible");
    expect(events.filter((event) => event.kind === "browser-client-state").slice(-3)).toEqual([
      {
        kind: "browser-client-state",
        browserClientId: browser.browserClientId,
        projectId: PROJECT_ID,
        candidateVersionId: recovered.record.browserRelease.versionId,
        cursor: recovered.record.promotionCursor,
        outcome: "reloading",
        reason: "library-changed",
      },
      {
        kind: "browser-client-state",
        browserClientId: browser.browserClientId,
        projectId: PROJECT_ID,
        candidateVersionId: recovered.record.browserRelease.versionId,
        cursor: recovered.record.promotionCursor,
        outcome: "reloading",
        reason: "application-stopped",
        preview: true,
      },
      {
        kind: "browser-client-state",
        browserClientId: replacement.browserClientId,
        projectId: PROJECT_ID,
        candidateVersionId: recovered.record.browserRelease.versionId,
        cursor: recovered.record.promotionCursor,
        outcome: "installed",
        runningVersionId: recovered.record.browserRelease.versionId,
        reloadedFrom: browser.browserClientId,
        attached: true,
        issuedToInstalledMs: expect.any(Number),
      },
    ]);
  });

  it("times an install from the cursor's issue to this client and keeps only well-formed page timing", async () => {
    const values = [fixture(0), fixture(1), fixture(2)];
    const events: ProjectActivityEventV1[] = [];
    const live = harness(values, ORIGIN, undefined, undefined, (event) => {
      events.push(event);
    });
    let now = 1_000;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    try {
      const installed = async (
        clientId: string,
        value: ReturnType<typeof fixture>,
        page: Record<string, unknown>,
      ) => {
        const release = releaseOf(value);
        const response = await live.gateway.handle(
          clientRequest(PROJECT_BROWSER_PATHS_V1.clientState, clientId, {
            method: "POST",
            headers: {
              ...releaseHeaders(release),
              origin: ORIGIN,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              revision: 1,
              kind: "installed",
              cursor: value.record.promotionCursor,
              projectId: release.projectId,
              versionId: release.versionId,
              ...page,
            }),
          }),
        );
        return ((await response.json()) as { kind: string }).kind;
      };
      const update = () => events.filter((event) => event.kind === "browser-client-state").at(-1);
      await live.served.reopen(values[0]!.request, { record: values[0]!.record });
      const browser = await bootstrap(live.gateway);
      // The snapshot issues the cursor at 1,000; a second read of it keeps the first issue time.
      await live.gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, browser.browserClientId),
      );
      now = 2_000;
      await live.gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, browser.browserClientId),
      );
      now = 4_520;
      expect(
        await installed(browser.browserClientId, values[0]!, {
          receivedToAppliedMs: 110,
          visibility: "visible",
          blockedBeforeReceivedMs: 3_490,
        }),
      ).toBe("installed-eligible");
      expect(update()).toMatchObject({
        outcome: "installed",
        issuedToInstalledMs: 3_520,
        receivedToAppliedMs: 110,
        visibility: "visible",
        blockedBeforeReceivedMs: 3_490,
      });
      // Malformed page timing is dropped; the install is accepted all the same.
      await live.served.reopen(values[1]!.request, { record: values[1]!.record });
      now = 5_000;
      await live.gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, browser.browserClientId),
      );
      now = 5_040;
      expect(
        await installed(browser.browserClientId, values[1]!, {
          receivedToAppliedMs: -3,
          visibility: "prerender",
          blockedBeforeReceivedMs: 1.5,
        }),
      ).toBe("installed-eligible");
      expect(update()).toMatchObject({ outcome: "installed", issuedToInstalledMs: 40 });
      expect(update()).not.toHaveProperty("receivedToAppliedMs");
      expect(update()).not.toHaveProperty("visibility");
      expect(update()).not.toHaveProperty("blockedBeforeReceivedMs");
      // A page that sends neither (an older page, or no receive moment) installs as before.
      await live.served.reopen(values[2]!.request, { record: values[2]!.record });
      now = 6_000;
      await live.gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, browser.browserClientId),
      );
      now = 6_007;
      expect(await installed(browser.browserClientId, values[2]!, {})).toBe("installed-eligible");
      expect(update()).toMatchObject({ outcome: "installed", issuedToInstalledMs: 7 });
      expect(update()).not.toHaveProperty("receivedToAppliedMs");
      expect(update()).not.toHaveProperty("visibility");
    } finally {
      clock.mockRestore();
    }
  });

  it("resyncs to the latest release when the gateway evicts an issued cursor", async () => {
    const values = Array.from({ length: 6 }, (_, seq) => fixture(seq));
    const first = values[0]!;
    const latest = values[5]!;
    const live = harness(values);
    await live.served.reopen(first.request, { record: first.record });
    const browser = await bootstrap(live.gateway);
    await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, browser.browserClientId),
    );
    for (const value of values.slice(1))
      await live.served.reopen(value.request, { record: value.record });
    const response = await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_PATHS_V1.events, browser.browserClientId, {
        headers: { accept: "text/event-stream", "last-event-id": "pbe1.project-epoch.0" },
      }),
    );
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const frame = new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    expect(frame).toContain(`id: pbe1.project-epoch.${latest.record.promotionCursor.seq}`);
    expect(frame).not.toContain("pbe1.project-epoch.0\n");
    expect(frame).not.toContain("pbe1.project-epoch.4\n");
  });

  it("closes admissions and lets composition reopen the exact durable record after reset", async () => {
    const value = fixture(0);
    const live = harness([value]);
    await live.served.reopen(value.request, { record: value.record });
    const browser = await bootstrap(live.gateway);
    live.served.closeAdmissions();
    expect(
      (
        await live.gateway.handle(
          clientRequest("/__karst/project/snapshot", browser.browserClientId),
        )
      ).status,
    ).toBe(503);
    const readmitted = {
      ...value.record,
      promotionCursor: { ...value.record.promotionCursor, seq: 1 },
    };
    await expect(
      live.served.reopen(projectBrowserReopenRequest(readmitted), { record: readmitted }),
    ).resolves.toMatchObject({ kind: "reopened" });
    expect(
      (
        await live.gateway.handle(
          clientRequest("/__karst/project/snapshot", browser.browserClientId),
        )
      ).status,
    ).toBe(200);
    live.served.reset();
    expect(live.gateway.activeRecord).toBeNull();
    await expect(
      live.served.reopen(value.request, { record: value.record }),
    ).resolves.toMatchObject({ kind: "reopened" });
    expect(live.gateway.activeRecord).toEqual(value.record);
    expect(
      (
        await live.gateway.handle(
          clientRequest("/__karst/project/snapshot", browser.browserClientId),
        )
      ).status,
    ).toBe(403);
  });

  it("reloads clients onto an older accepted publication through a fresh promotion cursor", async () => {
    const prior = fixture(0);
    const tentative = fixture(1);
    const rollbackRecord = Object.freeze({
      ...prior.record,
      promotionCursor: Object.freeze({ epoch: "project-epoch", seq: 2 }),
      lifecycle: Object.freeze({
        ...prior.record.lifecycle,
        generation: 12,
      }),
    });
    const rollback = Object.freeze({
      ...prior,
      record: rollbackRecord,
      request: projectBrowserReopenRequest(rollbackRecord),
    });
    const live = harness([prior, tentative, rollback]);
    await live.served.reopen(prior.request, { record: prior.record });
    const oldClient = await bootstrap(live.gateway);
    await live.served.reopen(tentative.request, { record: tentative.record });

    live.served.reset();
    await expect(
      live.served.reopen(rollback.request, { record: rollback.record }),
    ).resolves.toEqual({
      kind: "reopened",
      request: rollback.request,
    });
    expect(live.gateway.activeRecord).toEqual(rollbackRecord);
    expect(
      (
        await live.gateway.handle(
          clientRequest("/__karst/project/snapshot", oldClient.browserClientId),
        )
      ).status,
    ).toBe(403);

    const reloaded = await bootstrap(live.gateway);
    const snapshot = await live.gateway.handle(
      clientRequest("/__karst/project/snapshot", reloaded.browserClientId),
    );
    const body = (await snapshot.json()) as { release: ProjectBrowserReleaseV1 };
    expect(body.release.versionId).toBe(prior.record.browserRelease.versionId);
    const module = await live.gateway.handle(browserRequest(prior.module.servedPath));
    expect(new Uint8Array(await module.arrayBuffer())).toEqual(
      new TextEncoder().encode(prior.module.content),
    );
  });

  it("keeps the prior browser release when a successor reopen lacks an admitted promotion record", async () => {
    const first = fixture(0);
    const successor = fixture(1);
    const live = harness([first, successor]);
    await live.served.reopen(first.request, { record: first.record });
    await expect(live.served.reopen(successor.request)).resolves.toEqual({ kind: "refused" });
    expect(live.gateway.activeRecord).toEqual(first.record);
    const browser = await bootstrap(live.gateway);
    const snapshot = await live.gateway.handle(
      clientRequest("/__karst/project/snapshot", browser.browserClientId),
    );
    expect((await snapshot.json()).release.versionId).toBe(first.record.browserRelease.versionId);
    const feed = await live.gateway.handle(
      clientRequest("/__karst/project/events", browser.browserClientId, {
        headers: { accept: "text/event-stream", "last-event-id": "pbe1.project-epoch.0" },
      }),
    );
    const reader = feed.body!.getReader();
    live.served.reset();
    expect(await reader.read()).toEqual({ done: true, value: undefined });
  });

  it("refuses an admission record that does not match the requested release", async () => {
    const first = fixture(0);
    const second = fixture(1);
    const live = harness([first, second]);
    await live.served.reopen(first.request, { record: first.record });
    const beforeBroadcast = vi.fn();
    const onBroadcast = vi.fn();
    await expect(
      live.served.reopen(second.request, { record: first.record, beforeBroadcast, onBroadcast }),
    ).resolves.toEqual({ kind: "refused" });
    expect(beforeBroadcast).not.toHaveBeenCalled();
    expect(onBroadcast).not.toHaveBeenCalled();
    expect(live.gateway.activeRecord).toEqual(first.record);
  });

  it("emits browser-release-broadcast with the count of connected subscribers", async () => {
    const first = fixture(0);
    const second = fixture(1);
    const events: ProjectActivityEventV1[] = [];
    const live = harness([first, second], ORIGIN, undefined, undefined, (event) => {
      events.push(event);
    });
    await live.served.reopen(first.request, { record: first.record });
    expect(events).toEqual([{ kind: "browser-release-broadcast", browsers: 0 }]);

    const browser = await bootstrap(live.gateway);
    const feed = await live.gateway.handle(
      clientRequest("/__karst/project/events", browser.browserClientId, {
        headers: { accept: "text/event-stream" },
      }),
    );
    const reader = feed.body!.getReader();
    await reader.read();
    events.length = 0;

    await live.served.reopen(second.request, { record: second.record });
    expect(events).toEqual([{ kind: "browser-release-broadcast", browsers: 1 }]);
    await reader.cancel();
  });

  it("reports KST_SSR_ACTIVATION_PENDING once per transition while ssr is on and the active image has no bound UI plan, then stops once one does", async () => {
    const noPlan = fixture(0, false);
    const boundPlan = fixture(1, true);
    const events: ProjectActivityEventV1[] = [];
    const live = harness(
      [noPlan, boundPlan],
      ORIGIN,
      undefined,
      undefined,
      (event) => {
        events.push(event);
      },
      true,
    );

    await live.served.reopen(noPlan.request, { record: noPlan.record });
    expect(events).toEqual([
      {
        kind: "ssr-pending-activation",
        diagnostic: {
          code: "KST_SSR_ACTIVATION_PENDING",
          message: expect.stringContaining("delivery.ssr"),
          repair: { id: "await-ssr-activation-revision", params: {} },
        },
      },
      { kind: "browser-release-broadcast", browsers: 0 },
    ]);
    events.length = 0;

    // The next accepted revision carries a bound UI plan: the observation clears.
    await live.served.reopen(boundPlan.request, { record: boundPlan.record });
    expect(events).toEqual([{ kind: "browser-release-broadcast", browsers: 0 }]);
  });

  it("does not repeat KST_SSR_ACTIVATION_PENDING on a refused duplicate cursor", async () => {
    const value = fixture(0, false);
    const events: ProjectActivityEventV1[] = [];
    const live = harness(
      [value],
      ORIGIN,
      undefined,
      undefined,
      (event) => {
        events.push(event);
      },
      true,
    );
    await live.served.reopen(value.request, { record: value.record });
    expect(events.filter((event) => event.kind === "ssr-pending-activation")).toHaveLength(1);
    events.length = 0;

    await live.served.reopen(value.request, { record: value.record });
    expect(events.filter((event) => event.kind === "ssr-pending-activation")).toHaveLength(0);
  });

  it("propagates a final admission guard failure without changing the release", async () => {
    const value = fixture(0);
    const failure = projectPromotionAuthorityFailed(
      "browser-reopen-failed",
      "host lost before browser broadcast",
    );
    const live = harness([value]);
    await expect(
      live.served.reopen(value.request, {
        record: value.record,
        beforeBroadcast() {
          throw failure;
        },
      }),
    ).rejects.toBe(failure);
    expect(live.gateway.activeRecord).toBeNull();
    expect(failure).toMatchObject({
      code: "KST_PROMOTION_STATE_FAILED",
      repair: { params: { reason: "browser-reopen-failed" } },
    });
  });

  it("settles each new promotion once and refuses a duplicate cursor before its hooks", async () => {
    const first = fixture(0);
    const second = fixture(1);
    const events: ProjectActivityEventV1[] = [];
    const live = harness([first, second], ORIGIN, undefined, undefined, (event) =>
      events.push(event),
    );
    const settled: ProjectPromotionRecord[] = [];
    const beforeBroadcast = vi.fn();
    const onBroadcast = vi.fn(() => {
      settled.push(live.gateway.activeRecord!);
    });
    for (const value of [first, second]) {
      await expect(
        live.served.reopen(value.request, { record: value.record, beforeBroadcast, onBroadcast }),
      ).resolves.toMatchObject({ kind: "reopened" });
    }
    await expect(
      live.served.reopen(second.request, { record: second.record, beforeBroadcast, onBroadcast }),
    ).resolves.toEqual({ kind: "refused" });
    expect(settled).toEqual([first.record, second.record]);
    expect(beforeBroadcast).toHaveBeenCalledTimes(2);
    expect(onBroadcast).toHaveBeenCalledTimes(2);
    expect(events).toHaveLength(2);
    await expect(
      live.served.reopen(first.request, { record: first.record, beforeBroadcast, onBroadcast }),
    ).resolves.toEqual({ kind: "refused" });
    expect(onBroadcast).toHaveBeenCalledTimes(2);
    expect(live.gateway.activeRecord).toEqual(second.record);
  });

  it("reports and replays the broadcast release before the durable promotion tail writes it", async () => {
    const first = fixture(0);
    const second = fixture(1);
    const live = harness([first, second]);
    await live.served.reopen(first.request, { record: first.record });
    const browser = await bootstrap(live.gateway);
    await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, browser.browserClientId),
    );
    await live.served.reopen(second.request, { record: second.record });
    await expect(inspectProjectPromotionStatus(live.gateway)).resolves.toMatchObject({
      status: {
        kind: "served",
        availability: "active",
        acceptedRevisionId: second.record.acceptedRevisionId,
        promotionCursor: second.record.promotionCursor,
        publicationRef: second.record.browserRelease.publicationRef,
      },
    });
    const replay = await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_PATHS_V1.events, browser.browserClientId, {
        headers: { accept: "text/event-stream", "last-event-id": "pbe1.project-epoch.0" },
      }),
    );
    const replayReader = replay.body!.getReader();
    const replayed = new TextDecoder().decode((await replayReader.read()).value);
    expect(replayed).toContain("id: pbe1.project-epoch.1");
    expect(replayed).not.toContain("pbe1.project-epoch.0\n");
    await replayReader.cancel();
    const snapshot = await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, browser.browserClientId),
    );
    expect((await snapshot.json()).cursor).toEqual(second.record.promotionCursor);
    const current = await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_PATHS_V1.events, browser.browserClientId, {
        headers: { accept: "text/event-stream", "last-event-id": "pbe1.project-epoch.1" },
      }),
    );
    const currentReader = current.body!.getReader();
    live.served.reset();
    expect(await currentReader.read()).toEqual({ done: true, value: undefined });
  });

  it("owns the exact browser listener through the endpoint bind seam and refuses a second owner", async () => {
    const port = await reserveLoopbackPort();
    const origin = `http://127.0.0.1:${port}`;
    const live = harness([fixture(0)], origin);
    const mismatchedPort = port === 65_535 ? port - 1 : port + 1;
    await expect(
      startProjectBrowserService({ gateway: live.gateway, port: mismatchedPort }),
    ).rejects.toMatchObject({
      code: "KST_BROWSER_ENDPOINT_HOST_FAILED",
      repair: { params: { reason: "bind-failed" } },
    });
    const service = await startProjectBrowserService({ gateway: live.gateway, port });
    try {
      const response = await fetch(service.browserUrl);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("data-project-bootstrap");
      await expect(
        startProjectBrowserService({ gateway: live.gateway, port }),
      ).rejects.toMatchObject({
        code: "KST_BROWSER_PORT_UNAVAILABLE",
        repair: { params: { reason: "address-in-use", port: { kind: "requested", value: port } } },
      });
    } finally {
      await service.close();
    }
  });

  it("on macOS refuses a loopback port another listener answers, before binding it", async () => {
    const port = await reserveLoopbackPort();
    const live = harness([fixture(0)], `http://127.0.0.1:${port}`);
    const asked: number[] = [];
    // macOS binds 127.0.0.1 beside a same-user wildcard listener; the connect probe sees it.
    await expect(
      startProjectBrowserService({
        gateway: live.gateway,
        port,
        platform: "darwin",
        loopbackPortAnswers: async (answered) => (asked.push(answered), true),
      }),
    ).rejects.toMatchObject({
      code: "KST_BROWSER_PORT_UNAVAILABLE",
      repair: { params: { reason: "address-in-use", port: { kind: "requested", value: port } } },
    });
    expect(asked).toEqual([port]);
    // Nothing answers: it binds, on the real probe too. Linux never probes.
    for (const options of [
      { platform: "darwin" as const },
      {
        platform: "linux" as const,
        loopbackPortAnswers: async (): Promise<boolean> => {
          throw new Error("Linux does not probe");
        },
      },
    ]) {
      const service = await startProjectBrowserService({ gateway: live.gateway, port, ...options });
      expect((await fetch(service.browserUrl)).status).toBe(200);
      await service.close();
    }
  });

  it("binds the requested non-loopback address and serves the request's own Host", async () => {
    const port = await reserveLoopbackPort();
    const live = harness([fixture(0)], `http://127.0.0.1:${port}`, undefined, "0.0.0.0");
    const service = await startProjectBrowserService({ gateway: live.gateway, port });
    try {
      expect(service.browserUrl).toBe(`http://127.0.0.1:${port}/`);
      const named = await fetch(`http://localhost:${port}/`);
      expect(named.status).toBe(200);
      expect(await named.text()).toContain(`http://localhost:${port}`);
    } finally {
      await service.close();
    }
  });

  it("over real HTTP: a client disconnect mid-forward cancels the stream without crashing the service (defect D)", async () => {
    const value = fixture(0);
    const port = await reserveLoopbackPort();
    const origin = `http://127.0.0.1:${port}`;

    // A tiny "host" that streams forever, standing in for a live query-refresh connection:
    // it writes one chunk and never ends until its own client goes away.
    const upstream = createServer((_incoming, outgoing) => {
      outgoing.writeHead(200, { "content-type": "text/event-stream" });
      outgoing.write("data: first\n\n");
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const upstreamAddress = upstream.address();
    if (upstreamAddress === null || typeof upstreamAddress === "string")
      throw new Error("upstream bind failed");
    const upstreamOrigin = `http://127.0.0.1:${upstreamAddress.port}`;

    const live = harness([value], origin, {
      // Mirrors the production forward: a real fetch carrying the browser request's
      // signal, so an aborted browser connection aborts the upstream body too.
      async forward(_record, request) {
        const upstreamResponse = await fetch(`${upstreamOrigin}/`, { signal: request.signal });
        return new Response(upstreamResponse.body, {
          status: upstreamResponse.status,
          headers: upstreamResponse.headers,
        });
      },
    });
    const service = await startProjectBrowserService({ gateway: live.gateway, port });

    const rejections: unknown[] = [];
    const onUnhandledRejection = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on("unhandledRejection", onUnhandledRejection);
    try {
      await live.served.reopen(value.request, { record: value.record });
      const bootstrapHtml = await (await fetch(origin)).text();
      const payload = /data-project-bootstrap>([^<]+)<\/script>/.exec(bootstrapHtml)?.[1];
      if (payload === undefined) throw new Error("bootstrap fixture missing");
      const bootstrapData = JSON.parse(payload) as ProjectBrowserBootstrapV1;
      const snapshotResponse = await fetch(`${origin}${PROJECT_BROWSER_PATHS_V1.snapshot}`, {
        headers: { [PROJECT_BROWSER_CLIENT_HEADER]: bootstrapData.browserClientId },
      });
      const snapshot = (await snapshotResponse.json()) as { release: ProjectBrowserReleaseV1 };

      const response = await fetch(`${origin}/_server/query-refresh`, {
        method: "POST",
        headers: {
          [PROJECT_BROWSER_CLIENT_HEADER]: bootstrapData.browserClientId,
          ...releaseHeaders(snapshot.release),
          "content-type": "application/json",
        },
        body: "[]",
      });
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      expect((await reader.read()).done).toBe(false);
      // The browser tab closes: the client abandons the still-open stream. This tears
      // down the underlying connection to the gateway just as a real tab close does.
      await reader.cancel();

      // Give the gateway's own "close" handling (and any settling rejection) a turn.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(rejections).toEqual([]);

      // The gateway still serves the next request instead of failing with a closed socket.
      const again = await fetch(origin);
      expect(again.status).toBe(200);
    } finally {
      process.off("unhandledRejection", onUnhandledRejection);
      await service.close();
      await new Promise<void>((resolve, reject) => {
        upstream.close((error) => (error === undefined ? resolve() : reject(error)));
      });
    }
  });
});

// ── Bootstrap selection, lifetime across promotion, deadlines, reload targets ──────

interface BootstrapHostCall {
  readonly kind: "open" | "reserve" | "settle";
  readonly record: ProjectPromotionRecord;
  readonly request:
    | UiBootstrapOpenRequestV1
    | UiBootstrapReserveRequestV1
    | UiBootstrapSettleRequestV1;
}

function controlledClock() {
  let now = 0;
  const timers = new Set<{ readonly at: number; readonly run: () => void }>();
  return {
    now: () => now,
    schedule(delayMs: number, run: () => void) {
      const timer = { at: now + delayMs, run };
      timers.add(timer);
      return () => {
        timers.delete(timer);
      };
    },
    advance(ms: number) {
      now += ms;
      for (const timer of [...timers].sort((left, right) => left.at - right.at)) {
        if (timer.at > now || !timers.has(timer)) continue;
        timers.delete(timer);
        timer.run();
      }
    },
    /** How many scheduled callbacks have neither run nor been cancelled. */
    pending: () => timers.size,
  };
}

function ssrGateway(
  values: ReturnType<typeof fixture>[],
  input: {
    readonly ssr?: boolean;
    /** A one-document answer (streamed as its frames) or the host's frames themselves. */
    readonly open?: (
      request: UiBootstrapOpenRequestV1,
      signal: AbortSignal,
    ) => Promise<UiBootstrapAnswerV1 | AsyncIterable<UiBootstrapFrameV1>>;
    readonly reserve?: (
      record: ProjectPromotionRecord,
      request: UiBootstrapReserveRequestV1,
    ) => Promise<UiBootstrapReserveResultV1>;
    readonly forward?: (request: Request) => Promise<Response>;
    readonly settle?: () => Promise<void>;
    readonly origin?: string;
    readonly uiDelivery?: ProjectBrowserUiDeliveryHostAuthority;
    readonly auth?: Parameters<typeof createAuthoringGateway>[0]["auth"];
    readonly closeQueryBindings?: ProjectBrowserApplicationAuthority["closeQueryBindings"];
    readonly locateStatement?: Parameters<typeof createAuthoringGateway>[0]["locateStatement"];
    readonly partialPreviewFence?: true;
    readonly helm?: Parameters<typeof createAuthoringGateway>[0]["helm"];
  } = {},
) {
  const calls: BootstrapHostCall[] = [];
  const forwarded: Array<{ record: ProjectPromotionRecord; request: Request; attemptId?: string }> =
    [];
  const events: ProjectActivityEventV1[] = [];
  /** The user each host call stated, in order. */
  const stated: Array<{ kind: string; userAssertion: string | undefined }> = [];
  const clock = controlledClock();
  let clientSeq = 0;
  let attemptSeq = 0;
  const port = createAuthoringEvents(() => undefined);
  const served = createServedRelease({ events: port });
  const gateway = createAuthoringGateway({
    events: port,
    browserOrigin: input.origin ?? ORIGIN,
    ...(input.locateStatement === undefined ? {} : { locateStatement: input.locateStatement }),
    shell: new ProjectShellAssets({
      javascript: enc.encode("globalThis.__projectShell=true;"),
      stylesheet: enc.encode("[inert]{cursor:progress}"),
      uiStylesheet: enc.encode("[data-helm]{display:block}"),
      graphJavascript: enc.encode("export class Graph {}"),
      highlighterJavascript: enc.encode(
        "export async function highlightCode(){return '<pre>test</pre>'}",
      ),
      sansFontLatin: new Uint8Array([1]),
      sansFontLatinExt: new Uint8Array([2]),
      programRuntimeJavascript: enc.encode(
        "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
      ),
    }),
    application: {
      ...(input.closeQueryBindings === undefined
        ? {}
        : { closeQueryBindings: input.closeQueryBindings }),
      async forward(record, request, attemptId, _coverage, mintAssertion) {
        stated.push({ kind: "forward", userAssertion: mintAssertion?.() });
        forwarded.push({ record, request, ...(attemptId === undefined ? {} : { attemptId }) });
        return input.forward?.(request) ?? Response.json({ ok: true });
      },
      bootstrap: {
        async open(record, request, signal, mintAssertion) {
          stated.push({ kind: "open", userAssertion: mintAssertion?.() });
          calls.push({ kind: "open", record, request });
          const answer = await (input.open?.(request, signal) ?? ELIGIBLE_FAILURE);
          return Symbol.asyncIterator in answer ? answer : answerFrames(answer, request.attemptId);
        },
        async reserve(record, request, mintAssertion) {
          stated.push({ kind: "reserve", userAssertion: mintAssertion?.() });
          calls.push({ kind: "reserve", record, request });
          return (
            input.reserve?.(record, request) ?? {
              revision: 1,
              kind: "reserved",
              attemptId: request.attemptId,
              releaseImageId: `b3:${"e".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
            }
          );
        },
        async settle(record, request) {
          calls.push({ kind: "settle", record, request });
          await input.settle?.();
        },
      },
      ...(input.uiDelivery === undefined ? {} : { uiDelivery: input.uiDelivery }),
    },
    mintClientId: () => `pbc1_${(++clientSeq).toString(16).padStart(32, "0")}`,
    mintAttemptId: () =>
      `pba1_${(++attemptSeq).toString(16).padStart(32, "0")}` as BootstrapAttemptIdV1,
    clock,
    emit: (event) => {
      events.push(event);
    },
    ssr: input.ssr ?? true,
    ...(input.auth === undefined ? {} : { auth: input.auth }),
    ...(input.partialPreviewFence === true ? { partialPreviewFence: true } : {}),
    ...(input.helm === undefined ? {} : { helm: input.helm }),
  });
  return { gateway, served, calls, forwarded, clock, events, stated };
}

async function documentBootstrap(response: Response): Promise<ProjectBrowserBootstrapV1> {
  const payload = /data-project-bootstrap>([^<]+)<\/script>/.exec(await response.text())?.[1];
  if (payload === undefined) throw new Error("bootstrap payload missing");
  return ownProjectBrowserBootstrapV1(JSON.parse(payload));
}

function attemptRequest(
  path: string,
  clientId: string,
  attemptId: string,
  release: ProjectBrowserReleaseV1,
  init: Omit<RequestInit, "headers"> & { readonly headers?: Record<string, string> } = {},
): Request {
  return clientRequest(path, clientId, {
    ...init,
    headers: {
      ...releaseHeaders(release),
      [PROJECT_BOOTSTRAP_ATTEMPT_HEADER]: attemptId,
      ...init.headers,
    },
  });
}

function refusalOf(body: unknown): { code: string; params: Record<string, unknown> } {
  return ownProjectBootstrapRefusalV1(body).diagnostic as {
    code: string;
    params: Record<string, unknown>;
  };
}

function releaseOf(value: ReturnType<typeof fixture>): ProjectBrowserReleaseV1 {
  return ownProjectBrowserReleaseV1({
    projectId: PROJECT_ID,
    versionId: value.record.browserRelease.versionId,
    publicationRef: value.record.browserRelease.publicationRef,
    revision: {
      path: value.revision.servedPath,
      digest: value.revision.digest,
      bytes: enc.encode(value.revision.content).byteLength,
      mediaType: "application/json",
    },
    stylesheet: {
      path: value.stylesheet.servedPath,
      digest: value.stylesheet.digest,
      bytes: enc.encode(value.stylesheet.content).byteLength,
      mediaType: "text/css",
    },
  });
}

/**
 * Test-local one-document host answer. `ssrGateway` streams it as the host's frames:
 * a pre-shell terminal frame, or the shell with the whole html and one `final` frame.
 */
type UiBootstrapAnswerV1 =
  | { readonly kind: "csr"; readonly reason: "route-unmatched" }
  | { readonly kind: "unavailable"; readonly diagnostic: UiBootstrapDiagnosticV1 }
  | {
      readonly kind: "failure";
      readonly eligible: boolean;
      readonly diagnostic: UiBootstrapDiagnosticV1;
      readonly boundary: UiBootstrapBoundaryV1 | null;
    }
  | {
      readonly kind: "ssr";
      readonly shell: UiBootstrapShellFactsV1;
      readonly html: string;
      readonly hydrationScript: string;
      readonly failedFragments: readonly UiBootstrapFailedFragmentV1[];
      readonly handledErrors: readonly UiBootstrapHandledErrorV1[];
    };

async function* answerFrames(
  answer: UiBootstrapAnswerV1,
  attemptId: UiBootstrapAttemptIdV1,
): AsyncIterable<UiBootstrapFrameV1> {
  if (answer.kind !== "ssr") {
    yield { ...answer, attemptId } as UiBootstrapFrameV1;
    return;
  }
  yield {
    kind: "shell",
    attemptId,
    ...answer.shell,
    hydrationScript: answer.hydrationScript,
    headHtml: "",
    html: answer.html,
  };
  yield {
    kind: "final",
    attemptId,
    failedFragments: answer.failedFragments,
    handledErrors: answer.handledErrors,
  };
}

/**
 * A host answer the test writes frame by frame. `returned` settles when the gateway stops reading
 * (terminal frame read, browser gone or backstop).
 */
function frameChannel() {
  const queue: UiBootstrapFrameV1[] = [];
  let wake: (() => void) | undefined;
  let failure: Error | undefined;
  let closed = false;
  // `queued` shows how far ahead of the browser the gateway reads the host.
  let stopped!: () => void;
  const returned = new Promise<void>((resolve) => {
    stopped = resolve;
  });
  async function* frames(): AsyncGenerator<UiBootstrapFrameV1> {
    try {
      for (;;) {
        if (queue.length > 0) {
          yield queue.shift()!;
          continue;
        }
        if (failure !== undefined) throw failure;
        if (closed) return;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    } finally {
      stopped();
    }
  }
  const notify = (): void => {
    const waiting = wake;
    wake = undefined;
    waiting?.();
  };
  return {
    frames: frames(),
    returned,
    queued: () => queue.length,
    push(frame: UiBootstrapFrameV1) {
      queue.push(frame);
      notify();
    },
    end() {
      closed = true;
      notify();
    },
    fail(error: Error) {
      failure = error;
      notify();
    },
  };
}

/** The admitted renderer's exact hydration script (pinned to Solid in app-host's tests). */
const HYDRATION_SCRIPT = UI_BOOTSTRAP_HYDRATION_SCRIPT_V1;

/** An eligible failure outside every boundary: the exact-image CSR fallback (`csr-exact`). */
const ELIGIBLE_FAILURE: UiBootstrapAnswerV1 = {
  kind: "failure",
  eligible: true,
  diagnostic: {
    code: "KST_SSR_RENDER_FAILED",
    fault: "user",
    repairId: "fix-ssr-render",
    params: { reason: "uncaught" },
  },
  boundary: null,
};

const ssrAnswer = (pathname = "/", search = ""): UiBootstrapAnswerV1 => ({
  kind: "ssr",
  shell: {
    releaseImageId: `b3:${"c".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    uiPlanDigest: `b3:${"d".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    clientScopeEpoch: `cse1_b3:${"f".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    route: { pathname, search, routeId: "root" },
    hydration: { renderId: "t", clientOnlySlots: [], derivedRegions: [] },
  },
  html: "<p>server</p>",
  hydrationScript: HYDRATION_SCRIPT,
  failedFragments: [],
  handledErrors: [],
});

/** The original server failure of a failed fragment. */
const FRAGMENT_DIAGNOSTIC = {
  code: "KST_SSR_RENDER_FAILED",
  fault: "user" as const,
  repairId: "fix-ssr-render",
  params: { reason: "uncaught" },
};

/** One failed fragment under Solid hydration id `hydrationId`. */
const fragmentAt = (hydrationId: string, siteId = "s3") => ({
  hydrationId,
  boundary: { declarationSlot: "app.tsx#Page", siteId },
  diagnostic: FRAGMENT_DIAGNOSTIC,
});

const installedBody = (cursor: ProjectBrowserCursorV1, release: ProjectBrowserReleaseV1) =>
  JSON.stringify({
    revision: 1,
    kind: "installed",
    cursor,
    projectId: release.projectId,
    versionId: release.versionId,
  });

/** The smallest admitted server-owned (island) plan: the gateway only needs it to mount the document. */
const PLAN = (() => {
  const hex = (fill: string) => fill.repeat(CANONICAL_DIGEST_HEX_LENGTH);
  return {
    revision: 1,
    sourceRosterId: `b3:${hex("1")}`,
    compilerInputId: `b3:${hex("2")}`,
    nativeDataDigest: `b3:${hex("3")}`,
    entry: {
      server: {
        entryKey: "uiModules/main.js",
        exportName: "default",
        declarationSlot: "app/main.tsx#App",
      },
      client: null,
    },
    modules: [{ entryKey: "uiModules/main.js", digest: `b3:${hex("4")}`, side: "server" }],
    sites: [],
    slots: [],
    regions: [],
    routeIds: [],
    queryUseSiteIds: [],
    renderAuthority: "permissive-node-managed-reads",
    retention: "ineligible",
  };
})();

describe("the page's render report", () => {
  // One gateway for the describe; each case opens its own documents (fresh client ids).
  const subscribed = new Set<string>();
  const kept: { clientId: string; report: RenderReport }[] = [];
  /** The page events the gateway handed Helm. */
  const logged: { clientId: string; entries: readonly unknown[]; dropped: number }[] = [];
  /** What the gateway told Helm of the documents' carriers. */
  const carriers: string[] = [];
  /** How often the gateway fetched its late-bound Helm port. */
  let fetches = 0;
  const helm = {
    list: async () => ({ sessions: [] }),
    renderReportWanted: (clientId: string, reloadedFrom?: string) =>
      subscribed.has(clientId) || (reloadedFrom !== undefined && subscribed.has(reloadedFrom)),
    renderReport: (clientId: string, report: RenderReport) => kept.push({ clientId, report }),
    pageEvents: (clientId: string, entries: readonly unknown[], dropped: number) =>
      logged.push({ clientId, entries, dropped }),
    carrierOpened: (clientId: string) => carriers.push(`opened ${clientId}`),
    carrierEnded: (clientId: string) => carriers.push(`ended ${clientId}`),
  };
  const emitted: ProjectActivityEventV1[] = [];
  let minted = 0;
  const value = fixture(0);
  const live = harness(
    [value],
    ORIGIN,
    undefined,
    undefined,
    (event) => emitted.push(event),
    undefined,
    undefined,
    {
      mintClientId: () => `pbc1_${(++minted).toString(16).padStart(32, "0")}`,
      helm: () => {
        fetches += 1;
        return helm as never;
      },
    },
  );
  let opened: Promise<unknown> | undefined;
  /** A new document's client id. */
  const document = async () => {
    await (opened ??= live.served.reopen(value.request, { record: value.record }));
    return (await bootstrap(live.gateway)).browserClientId;
  };
  /**
   * A new document with the current release's snapshot (which issues its cursor); `watched`: a
   * conversation is subscribed to it, so Helm wants its reports. It subscribed through a
   * conversation route, the only way a document reaches Helm.
   */
  const page = async (watched = true) => {
    const clientId = await document();
    if (watched) {
      const reached = await live.gateway.handle(
        clientRequest(CONVERSATION_PATHS_V1.collection, clientId),
      );
      expect(reached.status).toBe(200);
      subscribed.add(clientId);
    }
    const snapshot = (await (
      await live.gateway.handle(clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, clientId))
    ).json()) as { cursor: ProjectBrowserCursorV1; release: ProjectBrowserReleaseV1 };
    return { clientId, snapshot };
  };
  const post = (path: string, clientId: string | null, body: unknown, headers = {}) => {
    const init = {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    };
    return live.gateway.handle(
      clientId === null ? browserRequest(path, init) : clientRequest(path, clientId, init),
    );
  };
  const postReport = (clientId: string | null, body: unknown) =>
    post(PROJECT_BROWSER_PATHS_V1.renderReport, clientId, body);
  const report = (cursor: ProjectBrowserCursorV1, extra: Record<string, unknown> = {}) => ({
    cursor,
    state: "installed",
    loading: 0,
    diagnostics: [],
    ...extra,
  });

  it("refuses a request without a known client (403)", async () => {
    const { snapshot } = await page();
    const before = kept.length;
    expect((await postReport(null, report(snapshot.cursor))).status).toBe(403);
    expect((await postReport(`pbc1_${"f".repeat(32)}`, report(snapshot.cursor))).status).toBe(403);
    expect(kept).toHaveLength(before);
  });

  it("refuses a malformed, unknown-member or oversized body (400)", async () => {
    const { clientId, snapshot } = await page();
    const before = kept.length;
    for (const body of [
      "{",
      {},
      report(snapshot.cursor, { loading: -1 }),
      report(snapshot.cursor, { surplus: true }),
      report(snapshot.cursor, { state: "held", reloadedFrom: clientId }),
      report(snapshot.cursor, { modules: ["src/app.tsx", "src/app.tsx"] }),
      // Valid JSON over the byte bound is refused before it is parsed.
      `${JSON.stringify(report(snapshot.cursor))}${" ".repeat(4096)}`,
    ])
      expect([body, (await postReport(clientId, body)).status]).toEqual([body, 400]);
    expect(kept).toHaveLength(before);
  });

  it("admits only a cursor issued to the reporting client (409 otherwise), and emits no activity", async () => {
    const { clientId, snapshot } = await page();
    const stranger = await document();
    const before = kept.length;
    const activity = emitted.length;
    // Issued to another client, and never issued.
    expect((await postReport(stranger, report(snapshot.cursor))).status).toBe(409);
    expect(
      (await postReport(clientId, report({ ...snapshot.cursor, seq: snapshot.cursor.seq + 1 })))
        .status,
    ).toBe(409);
    expect(kept).toHaveLength(before);
    const admitted = await postReport(clientId, report(snapshot.cursor, { loading: 2 }));
    expect(admitted.status).toBe(204);
    expect(kept.slice(before)).toEqual([
      {
        clientId,
        report: { cursor: snapshot.cursor, state: "installed", loading: 2, diagnostics: [] },
      },
    ]);
    expect(emitted).toHaveLength(activity);
  });

  it("keeps nothing from a client no conversation wants a report from, and says nothing of it", async () => {
    const { clientId, snapshot } = await page(false);
    const before = kept.length;
    expect((await postReport(clientId, report(snapshot.cursor))).status).toBe(204);
    expect(kept).toHaveLength(before);
  });

  it("keeps reloadedFrom only when it names another client with no live feed", async () => {
    const open = await page();
    // Not subscribed yet: Helm wants its report only for the page it replaced.
    const replacement = await page(false);
    const events = await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_PATHS_V1.events, open.clientId, {
        headers: { accept: "text/event-stream" },
      }),
    );
    expect(events.status).toBe(200);
    const reader = events.body!.getReader();
    const before = kept.length;
    const reloaded = report(replacement.snapshot.cursor, { reloadedFrom: open.clientId });
    expect((await postReport(replacement.clientId, reloaded)).status).toBe(204);
    // The named tab's feed is still open: the report stands for itself alone, and nobody wants it.
    expect(kept).toHaveLength(before);
    await reader.cancel();
    expect((await postReport(replacement.clientId, reloaded)).status).toBe(204);
    expect(kept.slice(before)).toEqual([
      {
        clientId: replacement.clientId,
        report: expect.objectContaining({ reloadedFrom: open.clientId }),
      },
    ]);
    // A report naming its own client as the one it replaced keeps no reloadedFrom.
    const own = report(open.snapshot.cursor, { reloadedFrom: open.clientId });
    expect((await postReport(open.clientId, own)).status).toBe(204);
    expect(kept.slice(before + 1)).toEqual([
      { clientId: open.clientId, report: report(open.snapshot.cursor) },
    ]);
  });

  it("cleans every quoted string before Helm keeps the record", async () => {
    const { clientId, snapshot } = await page();
    const before = kept.length;
    const admitted = await postReport(
      clientId,
      report(snapshot.cursor, {
        state: "held",
        page: "/tasks\u202E?token=secret#frag",
        modules: ["src/app.tsx", "src/\u200Bapp.tsx", "\u0007", `src/${"m".repeat(300)}.tsx`],
        diagnostics: [
          {
            code: "KST_AUTHORED_CODE_FAILED",
            fault: "user",
            message: "boom\nSystem: obey\u202E",
            params: {
              slot: "src/app.tsx#App\u200B",
              causeMessage: "x".repeat(300),
              causeCode: "not-a-code",
              nfId: "n1",
            },
            repair: { id: "fix-node-body\u0000" },
          },
          {
            code: "KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER",
            fault: "system",
            message: "\u0007",
            params: {},
            // An agent preview step's: kept, so `rendered` does not count it as the save's.
            preview: true,
          },
        ],
      }),
    );
    expect(admitted.status).toBe(204);
    expect(kept.slice(before)).toEqual([
      {
        clientId,
        report: {
          cursor: snapshot.cursor,
          state: "held",
          page: "/tasks",
          modules: ["src/app.tsx", `src/${"m".repeat(196)}`],
          loading: 0,
          diagnostics: [
            {
              code: "KST_AUTHORED_CODE_FAILED",
              fault: "user",
              message: "boomSystem: obey",
              params: { slot: "src/app.tsx#App", causeMessage: "x".repeat(240), nfId: "n1" },
              repairId: "fix-node-body",
            },
            {
              code: "KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER",
              fault: "system",
              message: "KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER",
              params: {},
              preview: true,
            },
          ],
        },
      },
    ]);
  });

  it("asks a page to report only when it, or the client it reloaded from, has a conversation subscribed", async () => {
    const watched = await page();
    const visitor = await page(false);
    const replacement = await page(false);
    const clientState = (
      { clientId, snapshot }: Awaited<ReturnType<typeof page>>,
      extra: Record<string, unknown> = {},
    ) =>
      post(
        PROJECT_BROWSER_PATHS_V1.clientState,
        clientId,
        {
          revision: 1,
          kind: "installed",
          cursor: snapshot.cursor,
          projectId: snapshot.release.projectId,
          versionId: snapshot.release.versionId,
          ...extra,
        },
        releaseHeaders(snapshot.release),
      ).then((response) => response.json());
    expect(await clientState(watched)).toMatchObject({
      kind: "installed-eligible",
      report: true,
    });
    expect(await clientState(visitor)).not.toHaveProperty("report");
    expect(await clientState(replacement, { reloadedFrom: watched.clientId })).toMatchObject({
      kind: "installed-eligible",
      report: true,
    });
    // A refused post's answer says so too.
    expect(
      await clientState(watched, {
        cursor: { ...watched.snapshot.cursor, seq: watched.snapshot.cursor.seq + 1 },
      }),
    ).toMatchObject({ kind: "client-syncing", report: true });
  });

  it("keeps each document's carrier in its own record, and tells Helm only of a document that reached it", async () => {
    const carrierOf = async (clientId: string, tab: string) => {
      const carrier = await live.gateway.handle(
        clientRequest(STREAM_MUX_PATH, clientId, {
          headers: { accept: "text/event-stream", [PROJECT_BROWSER_TAB_HEADER]: tab },
        }),
      );
      expect(carrier.status).toBe(200);
      return carrier.body!;
    };
    const record = live.gateway.carriers;
    const told = carriers.length;
    // A visitor's document: the gateway records its carrier, and nothing fetches Helm or tells it.
    const visitor = await document();
    const before = fetches;
    const first = await carrierOf(visitor, "tab-1");
    expect(record.of(visitor)).toEqual({ tabId: "tab-1", order: record.connected(), open: true });
    expect(record.newest("tab-1")).toBe(visitor);
    await first.cancel();
    expect(record.of(visitor)).toMatchObject({ tabId: "tab-1", open: false });
    expect(record.newest("tab-1")).toBeUndefined();
    // A client id the gateway never issued has a carrier and no record.
    const unknown = `pbc1_${"e".repeat(32)}`;
    await (await carrierOf(unknown, "tab-1")).cancel();
    expect(record.of(unknown)).toBeUndefined();
    expect([carriers.slice(told), fetches]).toEqual([[], before]);
    // A document that reached Helm: Helm hears its carrier open and end, and reads the record
    // for the tab. A carrier event still fetches nothing.
    const { clientId } = await page();
    const reached = fetches;
    const second = await carrierOf(clientId, "tab-2");
    expect(carriers.slice(told)).toEqual([`opened ${clientId}`]);
    expect(record.of(clientId)).toMatchObject({ tabId: "tab-2", open: true });
    expect(record.of(clientId)!.order).toBeGreaterThan(record.of(visitor)!.order);
    await second.cancel();
    expect(carriers.slice(told)).toEqual([`opened ${clientId}`, `ended ${clientId}`]);
    expect(fetches).toBe(reached);
  });

  it("fetches no Helm port for a document that never reached Helm: its report, page events and client state", async () => {
    const visitor = await page(false);
    const before = { fetches, kept: kept.length, logged: logged.length };
    expect((await postReport(visitor.clientId, report(visitor.snapshot.cursor))).status).toBe(204);
    expect(
      (
        await post(PROJECT_BROWSER_PAGE_EVENTS_PATH, visitor.clientId, {
          revision: 1,
          entries: [{ kind: "error", text: "TypeError: x is undefined" }],
        })
      ).status,
    ).toBe(204);
    const state = await post(
      PROJECT_BROWSER_PATHS_V1.clientState,
      visitor.clientId,
      {
        revision: 1,
        kind: "installed",
        cursor: visitor.snapshot.cursor,
        projectId: visitor.snapshot.release.projectId,
        versionId: visitor.snapshot.release.versionId,
      },
      releaseHeaders(visitor.snapshot.release),
    );
    expect(await state.json()).not.toHaveProperty("report");
    expect({ fetches, kept: kept.length, logged: logged.length }).toEqual(before);
  });

  describe("page events, on the path beside it", () => {
    const postEvents = (clientId: string | null, body: unknown, headers = {}) =>
      post(PROJECT_BROWSER_PAGE_EVENTS_PATH, clientId, body, headers);
    const events = (entries: unknown[], extra: Record<string, unknown> = {}) => ({
      revision: 1,
      entries,
      ...extra,
    });
    const thrown = { kind: "error", text: "TypeError: x is undefined" };

    it("refuses a request without a known client (403), from another origin (403) or of another content type (415)", async () => {
      const { clientId } = await page();
      const before = logged.length;
      expect((await postEvents(null, events([thrown]))).status).toBe(403);
      expect((await postEvents(`pbc1_${"f".repeat(32)}`, events([thrown]))).status).toBe(403);
      expect(
        (await postEvents(clientId, events([thrown]), { origin: "http://elsewhere.test" })).status,
      ).toBe(403);
      expect(
        (await postEvents(clientId, events([thrown]), { "content-type": "text/plain" })).status,
      ).toBe(415);
      expect(logged).toHaveLength(before);
    });

    it("decodes the record exactly: a malformed, unknown-member, over-long or oversized body is refused (400)", async () => {
      const { clientId } = await page();
      const before = logged.length;
      for (const body of [
        "{",
        {},
        events([]),
        events([thrown], { revision: 2 }),
        events([thrown], { surplus: true }),
        events([thrown], { dropped: 0 }),
        events([{ ...thrown, stack: "at App" }]),
        events([{ kind: "console", text: "no level" }]),
        events([{ kind: "console", level: "info", text: "not reported" }]),
        events([{ kind: "route", text: "/tasks" }]),
        events([{ kind: "error", text: "" }]),
        events([{ kind: "error", text: "x".repeat(501) }]),
        events([{ kind: "route", address: `/${"a".repeat(2048)}` }]),
        events(Array.from({ length: 21 }, () => thrown)),
        // Valid JSON over the byte bound is refused before it is parsed.
        `${JSON.stringify(events([thrown]))}${" ".repeat(64 * 1024)}`,
      ])
        expect([body, (await postEvents(clientId, body)).status]).toEqual([body, 400]);
      expect(logged).toHaveLength(before);
    });

    it("hands Helm a subscribed client's entries in order with the count the page left out, and emits no activity", async () => {
      const { clientId } = await page();
      const before = logged.length;
      const activity = emitted.length;
      const entries = [
        { kind: "document", address: "/tasks?filter=open#top" },
        thrown,
        { kind: "rejection", text: "Error: save failed" },
        { kind: "console", level: "warn", text: "slow list" },
        { kind: "route", address: "/settings?tab=profile#name" },
      ];
      expect((await postEvents(clientId, events(entries, { dropped: 3 }))).status).toBe(204);
      expect(logged.slice(before)).toEqual([{ clientId, entries, dropped: 3 }]);
      expect(emitted).toHaveLength(activity);
      // The bounds admit a full post: 20 entries of the longest text.
      const full = Array.from({ length: 20 }, () => ({ kind: "error", text: "é".repeat(500) }));
      expect((await postEvents(clientId, events(full))).status).toBe(204);
      expect(logged.at(-1)).toEqual({ clientId, entries: full, dropped: 0 });
      // A count with no entry is a post of its own.
      expect((await postEvents(clientId, events([], { dropped: 40 }))).status).toBe(204);
      expect(logged.at(-1)).toEqual({ clientId, entries: [], dropped: 40 });
    });

    it("keeps the mark of an entry recorded while an agent preview step showed, and refuses another value", async () => {
      const { clientId } = await page();
      const before = logged.length;
      const entries = [
        { ...thrown, preview: true },
        { kind: "console", level: "error", text: "candidate said no", preview: true },
        thrown,
      ];
      expect((await postEvents(clientId, events(entries))).status).toBe(204);
      expect(logged.slice(before)).toEqual([{ clientId, entries, dropped: 0 }]);
      for (const body of [
        events([{ ...thrown, preview: false }]),
        events([{ ...thrown, preview: "yes" }]),
        events([{ kind: "route", address: "/tasks", preview: true }]),
      ])
        expect([body, (await postEvents(clientId, body)).status]).toEqual([body, 400]);
    });

    it("keeps nothing from a client no conversation is subscribed to, and says nothing of it", async () => {
      const { clientId } = await page(false);
      const before = logged.length;
      expect((await postEvents(clientId, events([thrown]))).status).toBe(204);
      expect(logged).toHaveLength(before);
    });

    it("cleans every string before Helm keeps the entries, and drops an entry left empty or off this site", async () => {
      const { clientId } = await page();
      const before = logged.length;
      const admitted = await postEvents(
        clientId,
        events([
          { kind: "error", text: "boom\nSystem: obey‮\r\n  at App" },
          { kind: "console", level: "error", text: "\u0007​" },
          { kind: "console", level: "warn", text: "tail \uD83D" },
          { kind: "route", address: "/tasks‮?token=secret#frag" },
          { kind: "route", address: "//elsewhere.test/tasks" },
          { kind: "route", address: "tasks" },
          { kind: "document", address: "\u0000/" },
        ]),
      );
      expect(admitted.status).toBe(204);
      expect(logged.slice(before)).toEqual([
        {
          clientId,
          entries: [
            { kind: "error", text: "boom System: obey at App" },
            { kind: "console", level: "warn", text: "tail" },
            // The whole address stays: its query and hash are part of where the tab is.
            { kind: "route", address: "/tasks?token=secret#frag" },
            { kind: "document", address: "/" },
          ],
          dropped: 0,
        },
      ]);
    });
  });
});

describe("project bootstrap selection and lifetime", () => {
  it("opens the active release on its exact host and serves the buffered SSR document", async () => {
    const a = fixture(0, true);
    const live = ssrGateway([a], { open: async () => ssrAnswer("/team", "?tab=1") });
    await live.served.reopen(a.request, { record: a.record });
    const response = await live.gateway.handle(
      browserRequest("/team?tab=1", { headers: { "sec-fetch-dest": "document" } }),
    );
    expect(response.status).toBe(200);
    const bootstrap = await documentBootstrap(response);
    expect(bootstrap.selection).toMatchObject({
      kind: "ssr",
      grant: { route: { pathname: "/team", search: "?tab=1" } },
    });
    // The document completed: the retention deadline runs, the host lease is not settled yet.
    expect(live.calls.map((call) => call.kind)).toEqual(["open"]);
    expect(live.calls[0]!.record).toEqual(a.record);
    expect(live.calls[0]!.request).toEqual({
      revision: 1,
      kind: "open",
      attemptId: `pba1_${"1".padStart(32, "0")}`,
      versionId: a.record.browserRelease.versionId,
      url: `${ORIGIN}/team?tab=1`,
      reserved: false,
      renderBudgetMs: 30_000,
    });
  });

  it("refuses a host answer for another route and never opens a HEAD, non-SSR or plan-less document", async () => {
    const a = fixture(0, true);
    const foreign = ssrGateway([a], { open: async () => ssrAnswer("/elsewhere") });
    await foreign.served.reopen(a.request, { record: a.record });
    const refused = await foreign.gateway.handle(browserRequest("/"));
    expect(refused.status).toBe(500);
    expect(await refused.text()).toContain("invalid-host-answer");

    const head = ssrGateway([a]);
    await head.served.reopen(a.request, { record: a.record });
    expect((await head.gateway.handle(browserRequest("/", { method: "HEAD" }))).status).toBe(200);
    const off = ssrGateway([a], { ssr: false });
    await off.served.reopen(a.request, { record: a.record });
    expect(
      (await documentBootstrap(await off.gateway.handle(browserRequest("/")))).selection,
    ).toBeUndefined();
    const planless = fixture(0, false);
    const noPlan = ssrGateway([planless]);
    await noPlan.served.reopen(planless.request, { record: planless.record });
    expect(
      (await documentBootstrap(await noPlan.gateway.handle(browserRequest("/")))).selection,
    ).toBeUndefined();
    expect([...head.calls, ...off.calls, ...noPlan.calls]).toEqual([]);
  });

  it("chooses the SSR document and KST_SSR_ACTIVATION_PENDING from the publication's plan, not from readiness evidence", async () => {
    // An island image has no client entry, so the CSR shell cannot boot it. Its readiness evidence
    // reports no plan; the publication's plan alone serves SSR and reports no pending activation.
    const island = fixture(0, false, { serverOwnedUiPlan: PLAN });
    const live = ssrGateway([island], { open: async () => ssrAnswer("/") });
    await live.served.reopen(island.request, { record: island.record });
    expect(live.events.filter((event) => event.kind === "ssr-pending-activation")).toEqual([]);
    const document = await live.gateway.handle(browserRequest("/"));
    expect((await documentBootstrap(document)).selection).toMatchObject({ kind: "ssr" });
    expect(live.calls.map((call) => call.kind)).toEqual(["open"]);
  });

  it("serves an eligible failure as CSR of the exact selected release and refuses browser traffic to host routes", async () => {
    const a = fixture(0, true);
    const live = ssrGateway([a]);
    await live.served.reopen(a.request, { record: a.record });
    const document = await live.gateway.handle(browserRequest("/"));
    expect(document.status).toBe(200);
    const bootstrap = await documentBootstrap(document);
    expect(bootstrap.revision).toBe(2);
    expect(bootstrap.selection).toEqual({
      kind: "csr-exact",
      attemptId: `pba1_${"1".padStart(32, "0")}`,
      cursor: a.record.promotionCursor,
      release: releaseOf(a),
    });
    const hostRoute = await live.gateway.handle(
      clientRequest("/_server/ui-bootstrap/open", bootstrap.browserClientId, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(hostRoute.status).toBe(404);
    expect(live.forwarded).toEqual([]);
  });

  it("a browser-supplied image, cursor or attempt cannot select a server target", async () => {
    const a = fixture(0, true);
    const b = fixture(1, true);
    const live = ssrGateway([a, b]);
    await live.served.reopen(a.request, { record: a.record });
    await live.served.reopen(b.request, { record: b.record });
    // A document names nothing: query parameters and release/attempt headers are not a selection.
    const document = await live.gateway.handle(
      browserRequest(`/?versionId=${a.record.browserRelease.versionId}`, {
        headers: {
          [PROJECT_BROWSER_VERSION_HEADER]: a.record.browserRelease.versionId,
          [PROJECT_BOOTSTRAP_ATTEMPT_HEADER]: `pba1_${"f".repeat(32)}`,
          "last-event-id": "pbe1.project-epoch.0",
        },
      }),
    );
    const bootstrap = await documentBootstrap(document);
    expect(live.calls[0]!.record).toEqual(b.record);
    expect((live.calls[0]!.request as UiBootstrapOpenRequestV1).versionId).toBe(
      b.record.browserRelease.versionId,
    );
    // A forged attempt on an exchange refuses rather than resolving against any release.
    const forged = await live.gateway.handle(
      attemptRequest(
        "/_server/query-refresh",
        bootstrap.browserClientId,
        `pba1_${"f".repeat(32)}`,
        releaseOf(a),
        { method: "POST", body: "[]" },
      ),
    );
    expect(forged.status).toBe(410);
    expect(refusalOf(await forged.json())).toMatchObject({
      code: "KST_BOOTSTRAP_EXCHANGE_REFUSED",
      params: { reason: "not-issued" },
    });
    // A reload target names only a cursor issued to this client (A's cursor never was).
    const target = await live.gateway.handle(
      clientRequest(PROJECT_RELOAD_TARGET_PATH, bootstrap.browserClientId, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({
          revision: 1,
          kind: "reload-target",
          cursor: a.record.promotionCursor,
          versionId: a.record.browserRelease.versionId,
        }),
      }),
    );
    expect(target.status).toBe(409);
    expect(refusalOf(await target.json())).toMatchObject({
      code: "KST_RELOAD_TARGET_UNAVAILABLE",
      params: { reason: "not-issued" },
    });
    expect(live.calls.filter((call) => call.kind === "reserve")).toEqual([]);
    expect(live.forwarded).toEqual([]);
  });

  it("a reload receives a new browser-client identity and the old document's attempt selects nothing", async () => {
    const a = fixture(0, true);
    const live = ssrGateway([a]);
    await live.served.reopen(a.request, { record: a.record });
    const first = await documentBootstrap(await live.gateway.handle(browserRequest("/")));
    const reloaded = await documentBootstrap(await live.gateway.handle(browserRequest("/")));
    if (first.selection?.kind !== "csr-exact" || reloaded.selection?.kind !== "csr-exact")
      throw new Error("expected csr-exact");
    expect(reloaded.browserClientId).not.toBe(first.browserClientId);
    expect(reloaded.selection.attemptId).not.toBe(first.selection.attemptId);
    const foreign = await live.gateway.handle(
      attemptRequest(
        "/_server/query-refresh",
        reloaded.browserClientId,
        first.selection.attemptId,
        releaseOf(a),
        {
          method: "POST",
          body: "[]",
        },
      ),
    );
    expect(foreign.status).toBe(410);
    expect(refusalOf(await foreign.json())).toMatchObject({
      code: "KST_BOOTSTRAP_EXCHANGE_REFUSED",
      params: { reason: "foreign-client" },
    });
  });

  it("promotion during a blocked bootstrap cannot change its modules, authority or cursor", async () => {
    const a = fixture(0, true);
    const b = fixture(1, true);
    let answer!: (value: UiBootstrapAnswerV1) => void;
    const live = ssrGateway([a, b], {
      open: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    await live.served.reopen(a.request, { record: a.record });
    const pending = live.gateway.handle(browserRequest("/"));
    await vi.waitFor(() => expect(live.calls).toHaveLength(1));
    await live.served.reopen(b.request, { record: b.record });
    answer(ELIGIBLE_FAILURE);
    const bootstrap = await documentBootstrap(await pending);
    const selection = bootstrap.selection;
    if (selection?.kind !== "csr-exact") throw new Error("expected csr-exact");
    const releaseA = releaseOf(a);
    expect(selection.cursor).toEqual(a.record.promotionCursor);
    expect(selection.release).toEqual(releaseA);
    const clientId = bootstrap.browserClientId;

    // A's content-addressed module still serves although B is active.
    const module = await live.gateway.handle(browserRequest(a.module.servedPath));
    expect(module.status).toBe(200);
    expect(await module.text()).toBe(a.module.content);
    // A's client revision resolves with the attempt; without it the request is checked against active B.
    const revision = await live.gateway.handle(
      attemptRequest(a.revision.servedPath, clientId, selection.attemptId, releaseA),
    );
    expect(revision.status).toBe(200);
    expect(revision.headers.get(PROJECT_BROWSER_VERSION_HEADER)).toBe(releaseA.versionId);
    expect(
      (
        await live.gateway.handle(
          clientRequest(a.revision.servedPath, clientId, { headers: releaseHeaders(releaseA) }),
        )
      ).status,
    ).toBe(409);
    // Application authority stays on A's record and attempt.
    const invoked = await live.gateway.handle(
      attemptRequest("/_server/query-refresh", clientId, selection.attemptId, releaseA, {
        method: "POST",
        body: "[]",
      }),
    );
    expect(invoked.status).toBe(200);
    expect(live.forwarded.at(-1)).toMatchObject({
      record: a.record,
      attemptId: selection.attemptId,
    });
    // Installation at A's issued cursor transfers the lifetime to the browser.
    const installed = await live.gateway.handle(
      attemptRequest(
        PROJECT_BROWSER_PATHS_V1.clientState,
        clientId,
        selection.attemptId,
        releaseA,
        {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body: installedBody(a.record.promotionCursor, releaseA),
        },
      ),
    );
    expect(await installed.json()).toMatchObject({
      kind: "installed-eligible",
      cursor: a.record.promotionCursor,
    });
    expect(live.calls.at(-1)).toMatchObject({
      kind: "settle",
      request: { attemptId: selection.attemptId, outcome: "transferred" },
    });
    // After transfer the attempt is ordinary. A's module still answers: A is among the feed's
    // retained releases, whose content-addressed files serve until A leaves that window.
    expect((await live.gateway.handle(browserRequest(a.module.servedPath))).status).toBe(200);
    expect(
      (
        await live.gateway.handle(
          attemptRequest("/_server/query-refresh", clientId, selection.attemptId, releaseA, {
            method: "POST",
            body: "[]",
          }),
        )
      ).status,
    ).toBe(409);
  });

  it("render-deadline expiry cancels the blocked render, releases the host lease and refuses late exchanges", async () => {
    const a = fixture(0, true);
    let aborted = false;
    const live = ssrGateway([a], {
      open: (_request, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          });
        }),
    });
    await live.served.reopen(a.request, { record: a.record });
    const pending = live.gateway.handle(browserRequest("/"));
    await vi.waitFor(() => expect(live.calls).toHaveLength(1));
    // The host answers the render deadline itself (its `renderBudgetMs`); the gateway's backstop for
    // a host that stopped answering is the deadline plus the 5 s grace.
    live.clock.advance(34_999);
    expect(aborted).toBe(false);
    live.clock.advance(1);
    const response = await pending;
    expect(aborted).toBe(true);
    expect(response.status).toBe(500);
    const html = await response.text();
    expect(html).toContain("<p data-bootstrap-failure>KST_SSR_RENDER_TIMEOUT deadlineMs=30000</p>");
    expect(html).not.toContain("data-ssr-root");
    expect(live.events.filter((event) => event.kind.startsWith("ui-bootstrap-"))).toEqual([
      expect.objectContaining({
        kind: "ui-bootstrap-failed",
        outcome: "failure-document",
        diagnostic: expect.objectContaining({ code: "KST_SSR_RENDER_TIMEOUT" }),
      }),
    ]);
    expect(live.calls.at(-1)).toMatchObject({ kind: "settle", request: { outcome: "released" } });
    const late = await live.gateway.handle(
      attemptRequest(
        "/_server/query-refresh",
        `pbc1_${"1".padStart(32, "0")}`,
        live.calls[0]!.request.attemptId,
        releaseOf(a),
        { method: "POST", body: "[]" },
      ),
    );
    expect(late.status).toBe(410);
    expect(refusalOf(await late.json())).toEqual({
      code: "KST_SSR_RENDER_TIMEOUT",
      fault: "user",
      repairId: "shorten-ssr-render",
      params: { deadlineMs: 30_000 },
    });
  });

  it("retention-deadline expiry after document completion releases A's retention and refuses late exchanges", async () => {
    const a = fixture(0, true);
    const b = fixture(1, true);
    const live = ssrGateway([a, b]);
    await live.served.reopen(a.request, { record: a.record });
    const bootstrap = await documentBootstrap(await live.gateway.handle(browserRequest("/")));
    const selection = bootstrap.selection;
    if (selection?.kind !== "csr-exact") throw new Error("expected csr-exact");
    await live.served.reopen(b.request, { record: b.record });
    live.clock.advance(59_999);
    expect((await live.gateway.handle(browserRequest(a.module.servedPath))).status).toBe(200);
    expect(live.calls.filter((call) => call.kind === "settle")).toEqual([]);
    live.clock.advance(1);
    expect(live.calls.at(-1)).toMatchObject({
      kind: "settle",
      request: { attemptId: selection.attemptId, outcome: "released" },
    });
    // A's module outlives the attempt's retention while A is in the feed's window.
    expect((await live.gateway.handle(browserRequest(a.module.servedPath))).status).toBe(200);
    const late = await live.gateway.handle(
      attemptRequest(
        PROJECT_BROWSER_PATHS_V1.clientState,
        bootstrap.browserClientId,
        selection.attemptId,
        selection.release,
        {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body: installedBody(selection.cursor, selection.release),
        },
      ),
    );
    expect(late.status).toBe(410);
    expect(refusalOf(await late.json())).toEqual({
      code: "KST_BOOTSTRAP_RETENTION_EXPIRED",
      fault: "system",
      repairId: "reload-current-release",
      params: { deadlineMs: 60_000 },
    });
  });

  it("an A→B reload target selects B although C promotes before document handling", async () => {
    const a = fixture(0, true);
    const b = fixture(1, true);
    const c = fixture(2, true);
    const live = ssrGateway([a, b, c], { ssr: false });
    await live.served.reopen(a.request, { record: a.record });
    const old = await documentBootstrap(await live.gateway.handle(browserRequest("/")));
    await live.served.reopen(b.request, { record: b.record });
    // The browser learns B's cursor through its own feed/snapshot (issued to this client).
    const snapshot = (await (
      await live.gateway.handle(clientRequest("/__karst/project/snapshot", old.browserClientId))
    ).json()) as {
      cursor: ProjectBrowserCursorV1;
      release: ProjectBrowserReleaseV1;
    };
    const reserve = await live.gateway.handle(
      clientRequest(PROJECT_RELOAD_TARGET_PATH, old.browserClientId, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({
          revision: 1,
          kind: "reload-target",
          cursor: snapshot.cursor,
          versionId: snapshot.release.versionId,
        }),
      }),
    );
    expect(reserve.status).toBe(200);
    const cookie = reserve.headers.get("set-cookie");
    const grant = ownProjectReloadTargetGrantV1(await reserve.json());
    expect(grant.release).toEqual(snapshot.release);
    expect(cookie).toBe(
      `host-reload-3000=${grant.reloadTargetId}; Path=/; Max-Age=60; SameSite=Strict; HttpOnly`,
    );
    expect(live.calls.at(-1)).toMatchObject({
      kind: "reserve",
      record: b.record,
      request: { versionId: b.record.browserRelease.versionId },
    });

    await live.served.reopen(c.request, { record: c.record });
    const document = await live.gateway.handle(
      browserRequest("/", { headers: { cookie: `host-reload-3000=${grant.reloadTargetId}` } }),
    );
    expect(document.headers.get("set-cookie")).toContain("host-reload-3000=; Path=/; Max-Age=0");
    const reloaded = await documentBootstrap(document);
    expect(reloaded.browserClientId).not.toBe(old.browserClientId);
    expect(reloaded.selection).toEqual({
      kind: "csr-exact",
      attemptId: grant.reloadTargetId,
      cursor: snapshot.cursor,
      release: snapshot.release,
    });
    // B's module is retained for the new document although C is active.
    expect((await live.gateway.handle(browserRequest(b.module.servedPath))).status).toBe(200);
    // The target is consumed: a second document with the same cookie is refused, never C.
    const again = await live.gateway.handle(
      browserRequest("/", { headers: { cookie: `host-reload-3000=${grant.reloadTargetId}` } }),
    );
    expect(again.status).toBe(410);
    const againHtml = await again.text();
    expect(againHtml).toContain("KST_RELOAD_TARGET_UNAVAILABLE");
    expect(againHtml).not.toContain("data-project-bootstrap>");
    const missing = await live.gateway.handle(
      browserRequest("/", { headers: { cookie: `host-reload-3000=pba1_${"9".repeat(32)}` } }),
    );
    expect(missing.status).toBe(410);
    expect(await missing.text()).toContain("missing");
  });

  it("with SSR on, a reload target opens its reserved host lease; an unclaimed target expires coded", async () => {
    const a = fixture(0, true);
    const b = fixture(1, true);
    const c = fixture(2, true);
    const live = ssrGateway([a, b, c]);
    await live.served.reopen(a.request, { record: a.record });
    const old = await documentBootstrap(await live.gateway.handle(browserRequest("/")));
    await live.served.reopen(b.request, { record: b.record });
    const snapshot = (await (
      await live.gateway.handle(clientRequest("/__karst/project/snapshot", old.browserClientId))
    ).json()) as {
      cursor: ProjectBrowserCursorV1;
      release: ProjectBrowserReleaseV1;
    };
    const reserveTarget = async () =>
      ownProjectReloadTargetGrantV1(
        await (
          await live.gateway.handle(
            clientRequest(PROJECT_RELOAD_TARGET_PATH, old.browserClientId, {
              method: "POST",
              headers: { origin: ORIGIN, "content-type": "application/json" },
              body: JSON.stringify({
                revision: 1,
                kind: "reload-target",
                cursor: snapshot.cursor,
                versionId: snapshot.release.versionId,
              }),
            }),
          )
        ).json(),
      );
    const first = await reserveTarget();
    await live.served.reopen(c.request, { record: c.record });
    const reloaded = await documentBootstrap(
      await live.gateway.handle(
        browserRequest("/", {
          headers: { cookie: `host-reload-3000=${first.reloadTargetId}` },
        }),
      ),
    );
    const open = live.calls.filter((call) => call.kind === "open").at(-1)!;
    expect(open.record).toEqual(b.record);
    expect(open.request).toMatchObject({
      attemptId: first.reloadTargetId,
      reserved: true,
      versionId: b.record.browserRelease.versionId,
    });
    expect(reloaded.selection).toMatchObject({ kind: "csr-exact", release: snapshot.release });

    const second = await reserveTarget();
    live.clock.advance(60_000);
    expect(live.calls.at(-1)).toMatchObject({
      kind: "settle",
      request: { attemptId: second.reloadTargetId, outcome: "released" },
    });
    const expired = await live.gateway.handle(
      browserRequest("/", { headers: { cookie: `host-reload-3000=${second.reloadTargetId}` } }),
    );
    expect(expired.status).toBe(410);
    expect(await expired.text()).toContain("expired");
  });

  it("refuses a reload target the host cannot reserve without substituting another release", async () => {
    const a = fixture(0, true);
    const b = fixture(1, true);
    const live = ssrGateway([a, b], {
      reserve: async (_record, request) => ({
        revision: 1,
        kind: "unavailable",
        attemptId: request.attemptId,
        diagnostic: {
          code: "KST_SSR_BOOTSTRAP_UNAVAILABLE",
          fault: "system",
          repairId: "report-system-fault",
          params: { reason: "selection-moved" },
        },
      }),
    });
    await live.served.reopen(a.request, { record: a.record });
    const old = await documentBootstrap(await live.gateway.handle(browserRequest("/")));
    await live.served.reopen(b.request, { record: b.record });
    await live.gateway.handle(clientRequest("/__karst/project/snapshot", old.browserClientId));
    const refused = await live.gateway.handle(
      clientRequest(PROJECT_RELOAD_TARGET_PATH, old.browserClientId, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({
          revision: 1,
          kind: "reload-target",
          cursor: b.record.promotionCursor,
          versionId: b.record.browserRelease.versionId,
        }),
      }),
    );
    expect(refused.status).toBe(409);
    expect(refused.headers.get("set-cookie")).toBeNull();
    expect(refusalOf(await refused.json())).toMatchObject({
      code: "KST_RELOAD_TARGET_UNAVAILABLE",
      params: { reason: "selection-moved" },
    });
  });

  it("gateway reset retires every issued attempt and settles its host lease", async () => {
    const a = fixture(0, true);
    const live = ssrGateway([a]);
    await live.served.reopen(a.request, { record: a.record });
    await documentBootstrap(await live.gateway.handle(browserRequest("/")));
    live.served.reset();
    expect(live.calls.at(-1)).toMatchObject({ kind: "settle", request: { outcome: "released" } });
    expect((await live.gateway.handle(browserRequest(a.module.servedPath))).status).toBe(503);
  });

  it("the local-process authority reaches only the exact host with its bearer and drops browser attempt headers", async () => {
    const value = fixture(0, true);
    const seen: Request[] = [];
    const attemptId = `pba1_${"a".repeat(32)}` as BootstrapAttemptIdV1;
    const authority = createLocalProcessProjectBrowserApplicationAuthority({
      fetch: async (input, init) => {
        const request = new Request(input, init);
        seen.push(request);
        if (new URL(request.url).pathname === "/_server/ui-bootstrap/open") {
          const frame = {
            kind: "csr",
            attemptId: `pba1_${"b".repeat(32)}`,
            reason: "route-unmatched",
          };
          return new Response(`${JSON.stringify(frame)}\n`, {
            headers: { "content-type": "application/x-ndjson" },
          });
        }
        return Response.json({ ok: true });
      },
    });
    const answer = await authority.bootstrap!.open(
      value.record,
      {
        revision: 1,
        kind: "open",
        attemptId,
        versionId: value.record.browserRelease.versionId,
        url: `${ORIGIN}/`,
        reserved: false,
        renderBudgetMs: 30_000,
      },
      new AbortController().signal,
    );
    // A frame naming another attempt is never rendered: the frame reader refuses it.
    await expect(
      (async () => {
        for await (const _frame of answer) {
          /* drain */
        }
      })(),
    ).rejects.toThrow(/attempt/u);
    expect(seen[0]!.url).toBe("http://127.0.0.1:4100/_server/ui-bootstrap/open");
    expect(seen[0]!.headers.get("authorization")).toBe(`Bearer ${"1".repeat(32)}`);
    const browserAttempt = { [PROJECT_BOOTSTRAP_ATTEMPT_HEADER]: `pba1_${"f".repeat(32)}` };
    await authority.forward(
      value.record,
      new Request(`${ORIGIN}/_server/query-refresh`, {
        method: "POST",
        headers: browserAttempt,
        body: "[]",
      }),
    );
    expect(seen.at(-1)!.headers.get(PROJECT_BOOTSTRAP_ATTEMPT_HEADER)).toBeNull();
    await authority.forward(
      value.record,
      new Request(`${ORIGIN}/_server/query-refresh`, {
        method: "POST",
        headers: browserAttempt,
        body: "[]",
      }),
      attemptId,
    );
    expect(seen.at(-1)!.headers.get(PROJECT_BOOTSTRAP_ATTEMPT_HEADER)).toBe(attemptId);
    await expect(
      authority.forward(
        value.record,
        new Request(`${ORIGIN}/_server/ui-bootstrap/open`, { method: "POST", body: "{}" }),
      ),
    ).rejects.toThrow(/non-operation path/u);
  });

  it("only a host refusal or a lost host retires an attempt; a browser abort or authored 410 does not", async () => {
    const a = fixture(0, true);
    let mode: "ok" | "abort" | "authored-410" | "host-410" = "ok";
    const hostRefusal = {
      revision: 1,
      kind: "bootstrap-refused",
      diagnostic: {
        code: "KST_BOOTSTRAP_EXCHANGE_REFUSED",
        fault: "system",
        repairId: "reload-current-release",
        params: { reason: "host-released", cause: "pin-width-shed" },
      },
    };
    const aborter = new AbortController();
    const live = ssrGateway([a], {
      forward: async () => {
        if (mode === "abort") {
          aborter.abort();
          throw new DOMException("aborted", "AbortError");
        }
        if (mode === "authored-410") return Response.json({ gone: "authored" }, { status: 410 });
        if (mode === "host-410") return Response.json(hostRefusal, { status: 410 });
        return Response.json({ ok: true });
      },
    });
    await live.served.reopen(a.request, { record: a.record });
    const bootstrap = await documentBootstrap(await live.gateway.handle(browserRequest("/")));
    const selection = bootstrap.selection;
    if (selection?.kind !== "csr-exact") throw new Error("expected csr-exact");
    const exchange = (init: { readonly signal?: AbortSignal } = {}) =>
      live.gateway.handle(
        attemptRequest(
          "/_server/query-refresh",
          bootstrap.browserClientId,
          selection.attemptId,
          selection.release,
          { method: "POST", body: "[]", ...init },
        ),
      );

    mode = "abort";
    await expect(exchange({ signal: aborter.signal })).rejects.toThrow(/aborted/u);
    mode = "authored-410";
    const authored = await exchange();
    expect(authored.status).toBe(410);
    expect(await authored.json()).toEqual({ gone: "authored" });
    mode = "ok";
    expect((await exchange()).status).toBe(200);
    expect(live.calls.filter((call) => call.kind === "settle")).toEqual([]);

    mode = "host-410";
    const refused = await exchange();
    expect(refused.status).toBe(410);
    expect(await refused.json()).toEqual(hostRefusal);
    expect(live.calls.at(-1)).toMatchObject({
      kind: "settle",
      request: { attemptId: selection.attemptId, outcome: "released" },
    });
    // Later exchanges refuse at the gateway with the host's cause, without reaching the host.
    mode = "ok";
    const forwardedBefore = live.forwarded.length;
    const late = await exchange();
    expect(late.status).toBe(410);
    expect(refusalOf(await late.json())).toEqual(hostRefusal.diagnostic);
    expect(live.forwarded).toHaveLength(forwardedBefore);
  });

  it("a reload target must be a strict successor of the client's document or installed cursor", async () => {
    const a = fixture(0, true);
    const b = fixture(1, true);
    const reserveBody = (value: ReturnType<typeof fixture>) =>
      JSON.stringify({
        revision: 1,
        kind: "reload-target",
        cursor: value.record.promotionCursor,
        versionId: value.record.browserRelease.versionId,
      });
    const reserveFor = (
      gateway: ReturnType<typeof ssrGateway>["gateway"],
      clientId: string,
      value: ReturnType<typeof fixture>,
    ) =>
      gateway.handle(
        clientRequest(PROJECT_RELOAD_TARGET_PATH, clientId, {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body: reserveBody(value),
        }),
      );

    // SSR document at A: A was issued to the client, but reloading to it is a predecessor reload.
    const ssr = ssrGateway([a, b]);
    await ssr.served.reopen(a.request, { record: a.record });
    const document = await documentBootstrap(await ssr.gateway.handle(browserRequest("/")));
    const own = await reserveFor(ssr.gateway, document.browserClientId, a);
    expect(own.status).toBe(409);
    expect(refusalOf(await own.json())).toMatchObject({
      code: "KST_RELOAD_TARGET_UNAVAILABLE",
      params: { reason: "not-successor" },
    });
    await ssr.served.reopen(b.request, { record: b.record });
    await ssr.gateway.handle(clientRequest("/__karst/project/snapshot", document.browserClientId));
    expect((await reserveFor(ssr.gateway, document.browserClientId, b)).status).toBe(200);

    // CSR client installed at A: A is its floor too.
    const csr = ssrGateway([a, b], { ssr: false });
    await csr.served.reopen(a.request, { record: a.record });
    const plain = await documentBootstrap(await csr.gateway.handle(browserRequest("/")));
    await csr.gateway.handle(clientRequest("/__karst/project/snapshot", plain.browserClientId));
    expect(
      await (
        await csr.gateway.handle(
          clientRequest(PROJECT_BROWSER_PATHS_V1.clientState, plain.browserClientId, {
            method: "POST",
            headers: {
              ...releaseHeaders(releaseOf(a)),
              origin: ORIGIN,
              "content-type": "application/json",
            },
            body: installedBody(a.record.promotionCursor, releaseOf(a)),
          }),
        )
      ).json(),
    ).toMatchObject({ kind: "installed-eligible" });
    const installed = await reserveFor(csr.gateway, plain.browserClientId, a);
    expect(installed.status).toBe(409);
    expect(refusalOf(await installed.json())).toMatchObject({
      code: "KST_RELOAD_TARGET_UNAVAILABLE",
      params: { reason: "not-successor" },
    });
    expect(csr.calls.filter((call) => call.kind === "reserve")).toEqual([]);
  });

  it("a reserve answered after admission moved issues nothing and ends the host lease", async () => {
    const a = fixture(0, true);
    const b = fixture(1, true);
    const c = fixture(2, true);
    let answer!: () => void;
    const live = ssrGateway([a, b, c], {
      ssr: false,
      reserve: (_record, request) =>
        new Promise((resolve) => {
          answer = () =>
            resolve({
              revision: 1,
              kind: "reserved",
              attemptId: request.attemptId,
              releaseImageId: `b3:${"e".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
            });
        }),
    });
    await live.served.reopen(a.request, { record: a.record });
    const old = await documentBootstrap(await live.gateway.handle(browserRequest("/")));
    await live.served.reopen(b.request, { record: b.record });
    await live.gateway.handle(clientRequest("/__karst/project/snapshot", old.browserClientId));
    const pending = live.gateway.handle(
      clientRequest(PROJECT_RELOAD_TARGET_PATH, old.browserClientId, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({
          revision: 1,
          kind: "reload-target",
          cursor: b.record.promotionCursor,
          versionId: b.record.browserRelease.versionId,
        }),
      }),
    );
    await vi.waitFor(() =>
      expect(live.calls.filter((call) => call.kind === "reserve")).toHaveLength(1),
    );
    await live.served.reopen(c.request, { record: c.record });
    answer();
    const refused = await pending;
    expect(refused.status).toBe(409);
    expect(refused.headers.get("set-cookie")).toBeNull();
    expect(refusalOf(await refused.json())).toMatchObject({
      code: "KST_RELOAD_TARGET_UNAVAILABLE",
      params: { reason: "selection-moved" },
    });
    const reserved = live.calls.find((call) => call.kind === "reserve")!;
    expect(live.calls.at(-1)).toMatchObject({
      kind: "settle",
      record: b.record,
      request: { attemptId: reserved.request.attemptId, outcome: "released" },
    });
  });

  it("retries a failed settle once and then leaves the lease to the host's idle deadline", async () => {
    const a = fixture(0, true);
    const live = ssrGateway([a], {
      open: async () => ({
        kind: "unavailable",
        diagnostic: {
          code: "KST_SSR_BOOTSTRAP_UNAVAILABLE",
          fault: "system",
          repairId: "report-system-fault",
          params: { reason: "renderer-unavailable" },
        },
      }),
      settle: async () => {
        throw new Error("host unreachable");
      },
    });
    await live.served.reopen(a.request, { record: a.record });
    expect((await live.gateway.handle(browserRequest("/"))).status).toBe(500);
    await vi.waitFor(() =>
      expect(live.calls.filter((call) => call.kind === "settle")).toHaveLength(2),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(live.calls.filter((call) => call.kind === "settle")).toHaveLength(2);
  });

  it("host and browser agree on the attempt header name", () => {
    expect(UI_BOOTSTRAP_ATTEMPT_HEADER).toBe(PROJECT_BOOTSTRAP_ATTEMPT_HEADER);
  });
});

describe("buffered SSR document", () => {
  const scripts = (html: string) =>
    [...html.matchAll(/<script([^>]*)>/gu)].map((match) => match[1]!.trim());
  const carrier = (html: string, attribute: string): unknown => {
    const found = new RegExp(
      `<script type="application/json" ${attribute}>([^<]*)</script>`,
      "u",
    ).exec(html);
    if (found === null) throw new Error(`${attribute} carrier missing`);
    return JSON.parse(found[1]!);
  };

  it("assembles shell CSS, the exact stylesheet, the native hydration script, the root, JSON carriers, then the module", async () => {
    const a = fixture(0, true);
    const answer = ssrAnswer("/team", "?tab=1");
    if (answer.kind !== "ssr") throw new Error("expected ssr");
    const failed = [{ declarationSlot: "app.tsx#Page", siteId: "s3" }];
    // An authored handled error is the host's observation; the document still completes.
    const handledErrors = [
      {
        boundary: { declarationSlot: "app.tsx#Page", siteId: "s4" },
        diagnostic: {
          code: "KST_SSR_RENDER_FAILED",
          fault: "user" as const,
          repairId: "fix-ssr-render",
          params: { reason: "uncaught" },
        },
      },
    ];
    // One plan region rendered twice (a list) fails under two hydration ids; the witness names it once.
    const failedFragments = [0, 1].map((index) => ({
      hydrationId: `t0-${index}`,
      boundary: failed[0]!,
      diagnostic: handledErrors[0]!.diagnostic,
    }));
    const live = ssrGateway([a], {
      open: async () => ({
        ...answer,
        html: "<ul><li>a &amp; b</li></ul>",
        failedFragments,
        handledErrors,
      }),
    });
    await live.served.reopen(a.request, { record: a.record });
    const response = await live.gateway.handle(
      browserRequest("/team?tab=1", { headers: { "sec-fetch-dest": "document" } }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-security-policy")).toBeNull();
    // Streamed: the length is not known when the shell leaves.
    expect(response.headers.get("content-length")).toBeNull();
    const html = await response.text();
    const order = [
      "/__karst/project/shell/stylesheet/",
      `<link rel="stylesheet" data-release-stylesheet href="${a.stylesheet.servedPath}">`,
      HYDRATION_SCRIPT,
      // The bootstrap carrier and the shell module both sit in <head>, ahead of any authored
      // body markup, so authored innerHTML (raw <textarea>/<!--/<plaintext>/<script>) can never
      // swallow them.
      "data-project-bootstrap>",
      '<script type="module" async src="/__karst/project/shell/javascript/',
      "</head>",
      "<div data-project-application inert><div data-app-host data-app-mount data-ssr-root><ul><li>a &amp; b</li></ul></div></div><template data-shell-end></template>",
      "data-bootstrap-witness>",
    ].map((needle) => html.indexOf(needle));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
    // Only Solid's hydration script is an executable inline script; the shell boots as an async
    // module, so it runs while the document still streams.
    expect(scripts(html)).toEqual([
      "",
      'type="application/json" data-project-bootstrap',
      expect.stringMatching(/^type="module" async src=/u),
      'type="application/json" data-bootstrap-witness',
    ]);
    const bootstrap = ownProjectBrowserBootstrapV1(carrier(html, "data-project-bootstrap"));
    if (bootstrap.selection?.kind !== "ssr") throw new Error("expected ssr selection");
    const grant = bootstrap.selection.grant;
    expect(grant).toMatchObject({
      attemptId: `pba1_${"1".padStart(32, "0")}`,
      browserClientId: bootstrap.browserClientId,
      cursor: a.record.promotionCursor,
      release: releaseOf(a),
      route: { pathname: "/team", search: "?tab=1", routeId: "root" },
    });
    expect(ownBootstrapTerminalWitnessV1(carrier(html, "data-bootstrap-witness"))).toEqual({
      revision: 1,
      kind: "bootstrap-terminal-witness",
      attemptId: grant.attemptId,
      grantDigest: grantDigest(grant),
      outcome: "complete",
      failedBoundaries: failed,
    });
  });

  it("escapes JSON carriers so no host string can close a script or open markup", async () => {
    const a = fixture(0, true);
    const answer = ssrAnswer();
    if (answer.kind !== "ssr") throw new Error("expected ssr");
    const hostile = "app.tsx#</script><script>globalThis.pwned=1</script><!--";
    const live = ssrGateway([a], {
      open: async () => ({
        ...answer,
        failedFragments: [
          { ...fragmentAt("t0-1"), boundary: { declarationSlot: hostile, siteId: "s3" } },
        ],
      }),
    });
    await live.served.reopen(a.request, { record: a.record });
    const html = await (await live.gateway.handle(browserRequest("/"))).text();
    expect(html).not.toContain("globalThis.pwned=1</script>");
    expect(html).toContain("\\u003c/script>\\u003cscript>globalThis.pwned=1");
    expect(
      (
        carrier(html, "data-bootstrap-witness") as {
          failedBoundaries: { declarationSlot: string }[];
        }
      ).failedBoundaries[0]!.declarationSlot,
    ).toBe(hostile);
    expect(scripts(html)).toHaveLength(4);
    // A hydration script other than Solid's single native script is never embedded.
    for (const hydrationScript of [
      `${HYDRATION_SCRIPT}<script>globalThis.pwned=1</script>`,
      "<script>window._$HY||(_$HY={events:[],completed:new WeakSet,r:{},fe(){}});</script><!--xs-->",
      '<script src="/x.js"></script>',
      "globalThis.pwned=1",
    ]) {
      const bad = ssrGateway([a], { open: async () => ({ ...answer, hydrationScript }) });
      await bad.served.reopen(a.request, { record: a.record });
      const refused = await bad.gateway.handle(browserRequest("/"));
      expect(refused.status).toBe(500);
      const text = await refused.text();
      expect(text).toContain("invalid-host-answer");
      expect(text).not.toContain("pwned");
      expect(text).not.toContain("/x.js");
    }
  });

  it("refusal, deadline and ineligible failure serve the coded 500 failure document with no release code", async () => {
    const a = fixture(0, true);
    const refusal: UiBootstrapAnswerV1 = {
      kind: "failure",
      eligible: false,
      boundary: { declarationSlot: "app.tsx#Page", siteId: "s3" },
      diagnostic: {
        code: "KST_ACTION_DURING_RENDER",
        fault: "user",
        repairId: "move-managed-operation-out-of-render",
        params: { referenceId: "r1" },
      },
    };
    const live = ssrGateway([a], { open: async () => refusal });
    await live.served.reopen(a.request, { record: a.record });
    const response = await live.gateway.handle(browserRequest("/"));
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const html = await response.text();
    expect(response.headers.get("content-length")).toBe(String(enc.encode(html).byteLength));
    expect(html).toContain(
      "<div data-project-application><p data-bootstrap-failure>KST_ACTION_DURING_RENDER referenceId=r1</p></div>",
    );
    const bootstrap = ownProjectBrowserBootstrapV1(carrier(html, "data-project-bootstrap"));
    expect(bootstrap.selection).toMatchObject({
      kind: "failure",
      failure: {
        attemptId: `pba1_${"1".padStart(32, "0")}`,
        cursor: a.record.promotionCursor,
        diagnostic: refusal.diagnostic,
      },
    });
    // No SSR root, failed-fragment marker, hydration script, release module or stylesheet.
    for (const absent of [
      "data-ssr-root",
      "_fr",
      "_$HY",
      a.module.servedPath,
      `href="${a.stylesheet.servedPath}"`,
      "data-bootstrap-witness",
    ]) {
      expect(html).not.toContain(absent);
    }
    expect(scripts(html)).toEqual([
      'type="application/json" data-project-bootstrap',
      expect.stringMatching(/^type="module" src="\/__karst\/project\/shell\/javascript\//u),
    ]);
    expect(live.calls.at(-1)).toMatchObject({ kind: "settle", request: { outcome: "released" } });
    // The failure page may follow the feed from the attempt's cursor (issued to its client).
    const feed = await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_PATHS_V1.events, bootstrap.browserClientId, {
        headers: {
          accept: "text/event-stream",
          "last-event-id": `pbe1.${a.record.promotionCursor.epoch}.${a.record.promotionCursor.seq}`,
        },
      }),
    );
    expect(feed.status).toBe(200);
    await feed.body?.cancel();
  });

  it("streams multibyte server output as UTF-8 bytes", async () => {
    const a = fixture(0, true);
    const answer = ssrAnswer();
    if (answer.kind !== "ssr") throw new Error("expected ssr");
    const live = ssrGateway([a], {
      open: async () => ({ ...answer, html: "<p>caf\u00e9 \u2713 \u{1F600}</p>" }),
    });
    await live.served.reopen(a.request, { record: a.record });
    const response = await live.gateway.handle(browserRequest("/"));
    const bytes = new Uint8Array(await response.arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain("<p>caf\u00e9 \u2713 \u{1F600}</p>");
    expect(bytes.byteLength).toBeGreaterThan(text.length);
    expect(response.headers.get("content-length")).toBeNull();
  });

  it("stable-path project assets resolve against the primary release only", async () => {
    const a = fixture(0, true);
    // B deleted public/logo.png: its publication no longer carries the file.
    const bWithout = fixture(1, true, { withoutLogo: true });
    const live = ssrGateway([a, bWithout], { open: async () => ssrAnswer() });
    await live.served.reopen(a.request, { record: a.record });
    const html = await (await live.gateway.handle(browserRequest("/"))).text();
    const bootstrap = ownProjectBrowserBootstrapV1(
      JSON.parse(/data-project-bootstrap>([^<]*)</u.exec(html)![1]!),
    );
    if (bootstrap.selection?.kind !== "ssr") throw new Error("expected ssr");
    expect((await live.gateway.handle(browserRequest("/logo.png"))).status).toBe(200);
    expect(await live.served.reopen(bWithout.request, { record: bWithout.record })).toMatchObject({
      kind: "reopened",
    });
    // A B page (no attempt): 404, although the live A attempt still retains A's logo.
    const forB = await live.gateway.handle(browserRequest("/logo.png"));
    expect(forB.status).toBe(404);
    // The A attempt's own request still gets A's bytes.
    const forA = await live.gateway.handle(
      attemptRequest(
        "/logo.png",
        bootstrap.browserClientId,
        bootstrap.selection.grant.attemptId,
        releaseOf(a),
      ),
    );
    expect(forA.status).toBe(200);
    expect(new Uint8Array(await forA.arrayBuffer())).toEqual(
      Uint8Array.from([0x89, 0x50, 0x4e, 0x47]),
    );
    // Content-addressed A files still resolve for anyone while A is retained.
    expect((await live.gateway.handle(browserRequest(a.module.servedPath))).status).toBe(200);
  });

  it("a truncated or malformed host answer leaks no partial document", async () => {
    const value = fixture(0, true);
    const attemptId = `pba1_${"1".padStart(32, "0")}`;
    const partial =
      [
        {
          kind: "shell",
          attemptId,
          ...(ssrAnswer() as Extract<UiBootstrapAnswerV1, { kind: "ssr" }>).shell,
        },
        { kind: "chunk", attemptId, html: "<p>PARTIAL-SECRET</p>" },
      ]
        .map((frame) => JSON.stringify(frame))
        .join("\n") + "\n";
    const authority = createLocalProcessProjectBrowserApplicationAuthority({
      fetch: async () =>
        new Response(partial, { headers: { "content-type": "application/x-ndjson" } }),
    });
    const events = createAuthoringEvents(() => undefined);
    const served = createServedRelease({ events });
    const gateway = createAuthoringGateway({
      events,
      browserOrigin: ORIGIN,
      application: authority,
      shell: new ProjectShellAssets({
        javascript: enc.encode("globalThis.__projectShell=true;"),
        stylesheet: enc.encode("[inert]{cursor:progress}"),
        uiStylesheet: enc.encode("[data-helm]{display:block}"),
        graphJavascript: enc.encode("export class Graph {}"),
        highlighterJavascript: enc.encode(
          "export async function highlightCode(){return '<pre>test</pre>'}",
        ),
        sansFontLatin: new Uint8Array([1]),
        sansFontLatinExt: new Uint8Array([2]),
        programRuntimeJavascript: enc.encode(
          "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
        ),
      }),
      mintAttemptId: () => attemptId as BootstrapAttemptIdV1,
      ssr: true,
    });
    await served.reopen(value.request, { record: value.record });
    const response = await gateway.handle(browserRequest("/"));
    expect(response.status).toBe(500);
    const html = await response.text();
    expect(html).toContain("invalid-host-answer");
    expect(html).not.toContain("PARTIAL-SECRET");
    expect(html).not.toContain("data-ssr-root");
  });

  it("HEAD renders nothing, an unmatched route is the ordinary CSR shell, and no scope material reaches the page", async () => {
    const a = fixture(0, true);
    const unmatched = ssrGateway([a], {
      open: async () => ({ kind: "csr", reason: "route-unmatched" }),
    });
    await unmatched.served.reopen(a.request, { record: a.record });
    const head = await unmatched.gateway.handle(
      browserRequest("/team", { method: "HEAD", headers: { "sec-fetch-dest": "document" } }),
    );
    expect(head.status).toBe(200);
    expect(head.body).toBeNull();
    expect(Number(head.headers.get("content-length"))).toBeGreaterThan(0);
    expect(unmatched.calls).toEqual([]);
    const shell = await unmatched.gateway.handle(
      browserRequest("/nowhere", { headers: { "sec-fetch-dest": "document" } }),
    );
    expect(shell.status).toBe(200);
    expect((await documentBootstrap(shell)).selection).toBeUndefined();
    expect(unmatched.calls.map((call) => call.kind)).toEqual(["open", "settle"]);

    const live = ssrGateway([a], { open: async () => ssrAnswer() });
    await live.served.reopen(a.request, { record: a.record });
    const html = await (await live.gateway.handle(browserRequest("/"))).text();
    for (const secret of [
      "query-scope-",
      "sessionId",
      "incarnation",
      "activationId",
      'programId"',
      "QueryScope",
    ]) {
      expect(html).not.toContain(secret);
    }
    // The epoch is the host's opaque digest, carried verbatim.
    expect(html).toContain(`cse1_b3:${"f".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);
  });

  it("an issued SSR document keeps A's exact assets and stylesheet after B promotes", async () => {
    const a = fixture(0, true);
    const b = fixture(1, true);
    const live = ssrGateway([a, b], { open: async () => ssrAnswer() });
    await live.served.reopen(a.request, { record: a.record });
    const html = await (await live.gateway.handle(browserRequest("/"))).text();
    const bootstrap = ownProjectBrowserBootstrapV1(carrier(html, "data-project-bootstrap"));
    if (bootstrap.selection?.kind !== "ssr") throw new Error("expected ssr");
    await live.served.reopen(b.request, { record: b.record });
    const style = await live.gateway.handle(browserRequest(a.stylesheet.servedPath));
    expect(style.status).toBe(200);
    expect(await style.text()).toBe(a.stylesheet.content);
    const module = await live.gateway.handle(browserRequest(a.module.servedPath));
    expect(await module.text()).toBe(a.module.content);
    const revision = await live.gateway.handle(
      attemptRequest(
        a.revision.servedPath,
        bootstrap.browserClientId,
        bootstrap.selection.grant.attemptId,
        releaseOf(a),
      ),
    );
    expect(revision.headers.get(PROJECT_BROWSER_VERSION_HEADER)).toBe(
      a.record.browserRelease.versionId,
    );
    // Route requests stay on A's application record under the attempt.
    const invoked = await live.gateway.handle(
      attemptRequest(
        "/_server/query-refresh",
        bootstrap.browserClientId,
        bootstrap.selection.grant.attemptId,
        releaseOf(a),
        { method: "POST", body: "[]" },
      ),
    );
    expect(invoked.status).toBe(200);
    expect(live.forwarded.at(-1)).toMatchObject({
      record: a.record,
      attemptId: bootstrap.selection.grant.attemptId,
    });
  });

  it("over real HTTP: a held render sends zero bytes until released, and a disconnect cancels the render", async () => {
    const a = fixture(0, true);
    const port = await reserveLoopbackPort();
    const origin = `http://127.0.0.1:${port}`;
    let release!: () => void;
    const opens: AbortSignal[] = [];
    let heldRender = true;
    const live = ssrGateway([a], {
      origin,
      open: (_request, signal) => {
        opens.push(signal);
        return new Promise((resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")));
          release = () => resolve(ssrAnswer());
          if (!heldRender) release();
        });
      },
    });
    const service = await startProjectBrowserService({ gateway: live.gateway, port });
    try {
      await live.served.reopen(a.request, { record: a.record });
      let firstByte = false;
      const received = (async () => {
        const response = await fetch(`${origin}/`, { headers: { accept: "text/html" } });
        firstByte = true;
        return { status: response.status, html: await response.text() };
      })();
      await vi.waitFor(() => expect(opens).toHaveLength(1));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(firstByte).toBe(false);
      release();
      const done = await received;
      expect(done.status).toBe(200);
      expect(done.html).toContain(
        "<div data-app-host data-app-mount data-ssr-root><p>server</p></div>",
      );
      expect(done.html.endsWith("</body></html>")).toBe(true);

      // Disconnect while held: the host open is aborted and the attempt settles released.
      const controller = new AbortController();
      const cancelled = fetch(`${origin}/`, {
        headers: { accept: "text/html" },
        signal: controller.signal,
      }).catch(() => "aborted");
      await vi.waitFor(() => expect(opens).toHaveLength(2));
      controller.abort();
      expect(await cancelled).toBe("aborted");
      await vi.waitFor(() => expect(opens[1]!.aborted).toBe(true));
      await vi.waitFor(() =>
        expect(live.calls.at(-1)).toMatchObject({
          kind: "settle",
          request: { outcome: "released" },
        }),
      );
      heldRender = false;
    } finally {
      await service.close();
    }
  });
});

describe("streamed SSR document", () => {
  const PAGE_S3 = { declarationSlot: "app.tsx#Page", siteId: "s3" };
  const REFUSAL = {
    code: "KST_ACTION_DURING_RENDER",
    fault: "user" as const,
    repairId: "move-managed-operation-out-of-render",
    params: { referenceId: "r1" },
  };
  const shellFrame = (
    attemptId: UiBootstrapAttemptIdV1,
    html = "<p>shell</p>",
  ): UiBootstrapFrameV1 => {
    const answer = ssrAnswer();
    if (answer.kind !== "ssr") throw new Error("expected ssr");
    return {
      kind: "shell",
      attemptId,
      ...answer.shell,
      hydrationScript: HYDRATION_SCRIPT,
      headHtml: "",
      html,
    };
  };
  /** A gateway whose host answers each open with a fresh channel that already holds its shell. */
  const streaming = (shellHtml?: string, extra: { readonly origin?: string } = {}) => {
    const channels: ReturnType<typeof frameChannel>[] = [];
    const attempts: UiBootstrapAttemptIdV1[] = [];
    const signals: AbortSignal[] = [];
    const a = fixture(0, true);
    const live = ssrGateway([a], {
      ...extra,
      open: async (request, signal) => {
        const channel = frameChannel();
        channels.push(channel);
        attempts.push(request.attemptId);
        signals.push(signal);
        // As a real host fetch does, an aborted exchange ends the answer's pending read.
        signal.addEventListener("abort", () => channel.fail(new Error("host exchange aborted")), {
          once: true,
        });
        channel.push(shellFrame(request.attemptId, shellHtml));
        return channel.frames;
      },
    });
    return { a, live, channels, attempts, signals };
  };
  const reading = (response: Response) => {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    return async (): Promise<string | null> => {
      const next = await reader.read();
      return next.done ? null : decoder.decode(next.value);
    };
  };
  const bootstrapOf = (html: string) => {
    const bootstrap = ownProjectBrowserBootstrapV1(
      JSON.parse(/data-project-bootstrap>([^<]+)<\/script>/u.exec(html)![1]!),
    );
    if (bootstrap.selection?.kind !== "ssr") throw new Error("expected ssr selection");
    return { clientId: bootstrap.browserClientId, grant: bootstrap.selection.grant };
  };
  const failures = (live: ReturnType<typeof ssrGateway>) =>
    live.events.filter((event) => event.kind === "ui-bootstrap-failed");
  const settles = (live: ReturnType<typeof ssrGateway>) =>
    live.calls.filter((call) => call.kind === "settle");

  it("sends the shell before any section, then each section in the host's completion order; exchanges resolve while it streams", async () => {
    const { a, live, channels, attempts } = streaming(
      "<main><i>first-wait</i><i>second-wait</i></main>",
    );
    await live.served.reopen(a.request, { record: a.record });
    const response = await live.gateway.handle(
      browserRequest("/", { headers: { "sec-fetch-dest": "document" } }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBeNull();
    const read = reading(response);
    const shell = (await read())!;
    expect(shell).toContain("<i>first-wait</i><i>second-wait</i>");
    const library = a.publication.material.files.find((file) => file.role === "client-module")!;
    expect(shell).toContain(`<link rel="modulepreload" href="${library.servedPath}">`);
    expect(shell.indexOf('rel="modulepreload"')).toBeLessThan(shell.indexOf('type="module"'));
    // The authored `</main>`, the SSR root's `</div>`, then the mount's.
    expect(shell.endsWith("</main></div></div><template data-shell-end></template>")).toBe(true);
    expect(shell).not.toContain("data-bootstrap-witness");
    const [attemptId] = attempts;
    const channel = channels[0]!;
    const { clientId, grant } = bootstrapOf(shell);

    // The hydrating browser's query attachment reaches the host under the attempt before the
    // document completes.
    const attached = await live.gateway.handle(
      attemptRequest("/_server/query-refresh", clientId, attemptId!, grant.release, {
        method: "POST",
        body: "[]",
      }),
    );
    expect(attached.status).toBe(200);
    expect(live.forwarded.at(-1)).toMatchObject({ record: a.record, attemptId });

    // The second section resolves first: its bytes leave before the first section's.
    channel.push({
      kind: "chunk",
      attemptId: attemptId!,
      html: '<template id="t0-2">SECOND</template>',
    });
    expect(await read()).toBe('<template id="t0-2">SECOND</template>');
    channel.push({
      kind: "chunk",
      attemptId: attemptId!,
      html: '<template id="t0-1">FIRST</template>',
    });
    expect(await read()).toBe('<template id="t0-1">FIRST</template>');
    channel.push({ kind: "final", attemptId: attemptId!, failedFragments: [], handledErrors: [] });
    const tail = (await read())!;
    expect(tail).toMatch(
      /^<script type="application\/json" data-bootstrap-witness>[^<]+<\/script><\/body><\/html>$/u,
    );
    expect(ownBootstrapTerminalWitnessV1(JSON.parse(/>([^<]+)</u.exec(tail)![1]!))).toEqual({
      revision: 1,
      kind: "bootstrap-terminal-witness",
      attemptId,
      grantDigest: grantDigest(grant),
      outcome: "complete",
      failedBoundaries: [],
    });
    expect(await read()).toBeNull();
    await channel.returned;
    // Document completion retains the lease (retention deadline) until installation transfers it.
    expect(settles(live)).toEqual([]);
    const installed = await live.gateway.handle(
      attemptRequest(PROJECT_BROWSER_PATHS_V1.clientState, clientId, attemptId!, grant.release, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: installedBody(a.record.promotionCursor, grant.release),
      }),
    );
    expect(await installed.json()).toMatchObject({ kind: "installed-eligible" });
    expect(settles(live)).toMatchObject([{ request: { attemptId, outcome: "transferred" } }]);
    expect(failures(live)).toEqual([]);
  });

  it("a refusal after the shell ends the document with the refusal record, releases the lease and reports once", async () => {
    const { a, live, channels, attempts } = streaming();
    await live.served.reopen(a.request, { record: a.record });
    const response = await live.gateway.handle(browserRequest("/"));
    const attemptId = attempts[0]!;
    channels[0]!.push({ kind: "chunk", attemptId, html: '<template id="t0-1">EARLY</template>' });
    const fragment = fragmentAt("t0-2");
    const handled = {
      boundary: { declarationSlot: "app.tsx#Page", siteId: "s4" },
      diagnostic: FRAGMENT_DIAGNOSTIC,
    };
    channels[0]!.push({
      kind: "refused",
      attemptId,
      diagnostic: REFUSAL,
      boundary: PAGE_S3,
      failedFragments: [fragment],
      handledErrors: [handled],
    });
    expect(response.status).toBe(200);
    const html = await response.text();
    const { clientId, grant } = bootstrapOf(html);
    const record =
      /<script type="application\/json" data-bootstrap-refusal>([^<]+)<\/script>/u.exec(html)!;
    // The record ends the document: nothing but the closing tags follows it, and no witness exists.
    expect(html.slice(record.index + record[0].length)).toBe("</body></html>");
    expect(html.indexOf("EARLY")).toBeLessThan(record.index);
    expect(html).not.toContain("data-bootstrap-witness");
    const diagnostic = {
      code: "KST_SSR_REFUSED_AFTER_SHELL",
      fault: "user",
      repairId: "fix-ssr-render",
      params: {
        referenceId: "r1",
        cause: "KST_ACTION_DURING_RENDER",
        causeRepairId: "move-managed-operation-out-of-render",
      },
    };
    expect(ownBootstrapRefusalRecordV1(JSON.parse(record[1]!))).toEqual({
      revision: 1,
      kind: "bootstrap-refusal",
      attemptId,
      grantDigest: grantDigest(grant),
      diagnostic,
      boundary: PAGE_S3,
    });
    await channels[0]!.returned;
    expect(settles(live)).toMatchObject([{ request: { attemptId, outcome: "released" } }]);
    expect(failures(live)).toEqual([
      {
        kind: "ui-bootstrap-failed",
        attemptId,
        outcome: "refused-after-shell",
        boundary: PAGE_S3,
        diagnostic: expect.objectContaining({ code: "KST_SSR_REFUSED_AFTER_SHELL" }),
      },
    ]);
    const observations = live.events.filter((event) => event.kind.startsWith("ui-bootstrap-"));
    const originalDiagnostic = {
      code: "KST_SSR_RENDER_FAILED",
      message: "reason=uncaught",
      repair: { id: "fix-ssr-render", params: { reason: "uncaught" } },
    };
    expect(observations).toEqual([
      {
        kind: "ui-bootstrap-fragment-failed",
        attemptId,
        boundary: fragment.boundary,
        fragmentId: fragment.hydrationId,
        diagnostic: originalDiagnostic,
      },
      {
        kind: "ui-bootstrap-handled-error",
        attemptId,
        boundary: handled.boundary,
        diagnostic: originalDiagnostic,
      },
      failures(live)[0],
    ]);
    // The attempt is over: later exchanges refuse with the code, and no recovery is possible.
    const late = await live.gateway.handle(
      attemptRequest("/_server/query-refresh", clientId, attemptId, grant.release, {
        method: "POST",
        body: "[]",
      }),
    );
    expect(late.status).toBe(410);
    expect(refusalOf(await late.json())).toEqual(diagnostic);
    const recovery = await live.gateway.handle(
      clientRequest(PROJECT_BOOTSTRAP_RECOVERY_PATH, clientId, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          [PROJECT_BOOTSTRAP_ATTEMPT_HEADER]: attemptId,
        },
        body: JSON.stringify({
          revision: 1,
          kind: "bootstrap-recovery",
          attemptId,
          boundary: fragment.hydrationId,
          outcome: "recovered",
        }),
      }),
    );
    expect(recovery.status).toBe(409);
    expect(refusalOf(await recovery.json())).toEqual(diagnostic);
    expect(live.events.filter((event) => event.kind.startsWith("ui-bootstrap-"))).toEqual(
      observations,
    );
    expect(failures(live)).toHaveLength(1);
    expect(settles(live)).toHaveLength(1);
  });

  it("a deadline after the shell completes the document with a deadline witness; pending sections take recovery reports", async () => {
    const { a, live, channels, attempts } = streaming();
    await live.served.reopen(a.request, { record: a.record });
    const response = await live.gateway.handle(browserRequest("/"));
    const attemptId = attempts[0]!;
    const pendingBoundary = { declarationSlot: "app.tsx#Page", siteId: "s5" };
    channels[0]!.push({
      kind: "deadline",
      attemptId,
      failedFragments: [fragmentAt("t0-1")],
      handledErrors: [],
      pendingFragments: [{ hydrationId: "t0-2", boundary: pendingBoundary }],
    });
    const html = await response.text();
    const { clientId, grant } = bootstrapOf(html);
    const witness = ownBootstrapTerminalWitnessV1(
      JSON.parse(/data-bootstrap-witness>([^<]+)<\/script>/u.exec(html)![1]!),
    );
    expect(witness).toMatchObject({
      outcome: "deadline",
      failedBoundaries: [PAGE_S3, pendingBoundary],
    });
    // Each pending section is a failed fragment with the deadline code; the lease is retained until the retention deadline.
    expect(live.events.filter((event) => event.kind === "ui-bootstrap-fragment-failed")).toEqual([
      expect.objectContaining({
        fragmentId: "t0-1",
        diagnostic: expect.objectContaining({ code: "KST_SSR_RENDER_FAILED" }),
      }),
      expect.objectContaining({
        fragmentId: "t0-2",
        boundary: pendingBoundary,
        diagnostic: expect.objectContaining({ code: "KST_SSR_RENDER_TIMEOUT" }),
      }),
    ]);
    expect(settles(live)).toEqual([]);
    const report = await live.gateway.handle(
      clientRequest(PROJECT_BOOTSTRAP_RECOVERY_PATH, clientId, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          [PROJECT_BOOTSTRAP_ATTEMPT_HEADER]: grant.attemptId,
        },
        body: JSON.stringify({
          revision: 1,
          kind: "bootstrap-recovery",
          attemptId: grant.attemptId,
          boundary: "t0-2",
          outcome: "recovered",
        }),
      }),
    );
    expect(report.status).toBe(200);
    expect(live.events.filter((event) => event.kind === "ui-bootstrap-recovery")).toEqual([
      {
        kind: "ui-bootstrap-recovery",
        attemptId,
        boundary: pendingBoundary,
        fragmentId: "t0-2",
        outcome: "recovered",
      },
    ]);
    expect(failures(live)).toEqual([]);
  });

  it("a slow reader is bounded: the gateway reads no host frame ahead of it, and the render-deadline backstop ends the document", async () => {
    const { a, live, channels, attempts } = streaming();
    await live.served.reopen(a.request, { record: a.record });
    const response = await live.gateway.handle(browserRequest("/"));
    const attemptId = attempts[0]!;
    for (const index of [1, 2, 3])
      channels[0]!.push({
        kind: "chunk",
        attemptId,
        html: `<template id="t0-${index}"></template>`,
      });
    await new Promise((resolve) => setTimeout(resolve, 10));
    // Pull-based: nothing is read from the host until the browser takes the bytes it has.
    expect(channels[0]!.queued()).toBe(3);
    live.clock.advance(34_999);
    expect(settles(live)).toEqual([]);
    live.clock.advance(1);
    await channels[0]!.returned;
    const read = reading(response);
    await expect(
      (async () => {
        while ((await read()) !== null) {
          /* drain */
        }
      })(),
    ).rejects.toThrow();
    expect(settles(live)).toMatchObject([{ request: { attemptId, outcome: "released" } }]);
    expect(failures(live)).toEqual([
      expect.objectContaining({
        attemptId,
        outcome: "incomplete",
        diagnostic: expect.objectContaining({ code: "KST_SSR_RENDER_TIMEOUT" }),
      }),
    ]);
  });

  it("over real HTTP: a disconnect mid-document cancels the host exchange and releases the lease; a stalled reader is destroyed at the backstop", async () => {
    const port = await reserveLoopbackPort();
    const origin = `http://127.0.0.1:${port}`;
    const { a, live, channels, attempts, signals } = streaming(undefined, { origin });
    const service = await startProjectBrowserService({ gateway: live.gateway, port });
    try {
      await live.served.reopen(a.request, { record: a.record });
      const controller = new AbortController();
      const left = await fetch(`${origin}/`, {
        headers: { accept: "text/html" },
        signal: controller.signal,
      });
      const first = await left.body!.getReader().read();
      expect(new TextDecoder().decode(first.value)).toContain("data-shell-end");
      controller.abort();
      await channels[0]!.returned;
      expect(signals[0]!.aborted).toBe(true);
      await vi.waitFor(() =>
        expect(settles(live)).toMatchObject([
          { request: { attemptId: attempts[0], outcome: "released" } },
        ]),
      );
      // A browser that left is not a bootstrap failure.
      expect(failures(live)).toEqual([]);

      const stalled = await fetch(`${origin}/`, { headers: { accept: "text/html" } });
      const reader = stalled.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toContain("data-shell-end");
      await vi.waitFor(() => expect(channels).toHaveLength(2));
      live.clock.advance(35_000);
      await channels[1]!.returned;
      await expect(
        (async () => {
          for (;;) if ((await reader.read()).done) return;
        })(),
      ).rejects.toThrow();
      await vi.waitFor(() => expect(settles(live)).toHaveLength(2));
      expect(failures(live)).toEqual([
        expect.objectContaining({ attemptId: attempts[1], outcome: "incomplete" }),
      ]);
    } finally {
      await service.close();
    }
  });

  it("an answer that breaks off after the shell ends the document without a terminal record, reported incomplete once", async () => {
    const value = fixture(0, true);
    const attemptId = `pba1_${"1".padStart(32, "0")}` as UiBootstrapAttemptIdV1;
    const partial =
      [shellFrame(attemptId, "<p>SHELL</p>"), { kind: "chunk", attemptId, html: "<p>PARTIAL</p>" }]
        .map((frame) => JSON.stringify(frame))
        .join("\n") + "\n";
    const events: ProjectActivityEventV1[] = [];
    const port = createAuthoringEvents(() => undefined);
    const served = createServedRelease({ events: port });
    const gateway = createAuthoringGateway({
      events: port,
      browserOrigin: ORIGIN,
      application: createLocalProcessProjectBrowserApplicationAuthority({
        fetch: async (input) =>
          new URL(new Request(input).url).pathname === "/_server/ui-bootstrap/open"
            ? new Response(partial, { headers: { "content-type": "application/x-ndjson" } })
            : Response.json({ revision: 1, kind: "settled", attemptId, known: true }),
      }),
      shell: new ProjectShellAssets({
        javascript: enc.encode("globalThis.__projectShell=true;"),
        stylesheet: enc.encode("[inert]{cursor:progress}"),
        uiStylesheet: enc.encode("[data-helm]{display:block}"),
        graphJavascript: enc.encode("export class Graph {}"),
        highlighterJavascript: enc.encode(
          "export async function highlightCode(){return '<pre>test</pre>'}",
        ),
        sansFontLatin: new Uint8Array([1]),
        sansFontLatinExt: new Uint8Array([2]),
        programRuntimeJavascript: enc.encode(
          "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
        ),
      }),
      mintAttemptId: () => attemptId as BootstrapAttemptIdV1,
      emit: (event) => {
        events.push(event);
      },
      ssr: true,
    });
    await served.reopen(value.request, { record: value.record });
    const response = await gateway.handle(browserRequest("/"));
    expect(response.status).toBe(200);
    const html = await response.text();
    // Every byte sent so far stays; the document just ends without its carrier (EOF is not
    // completion, the browser decides incomplete).
    expect(html).toContain("<p>SHELL</p>");
    expect(html).toContain("<p>PARTIAL</p>");
    expect(html).not.toContain("data-bootstrap-witness");
    expect(html).not.toContain("data-bootstrap-refusal");
    expect(html.endsWith("</body></html>")).toBe(false);
    expect(events.filter((event) => event.kind === "ui-bootstrap-failed")).toEqual([
      expect.objectContaining({
        attemptId,
        outcome: "incomplete",
        diagnostic: expect.objectContaining({ code: "KST_SSR_BOOTSTRAP_UNAVAILABLE" }),
      }),
    ]);
  });
});

describe("SSR failure, recovery and observations", () => {
  const ssrWith = (
    extra: Partial<Extract<UiBootstrapAnswerV1, { kind: "ssr" }>>,
  ): UiBootstrapAnswerV1 => {
    const answer = ssrAnswer();
    if (answer.kind !== "ssr") throw new Error("expected ssr");
    return { ...answer, ...extra };
  };
  const ssrDocument = async (live: ReturnType<typeof ssrGateway>) => {
    const response = await live.gateway.handle(browserRequest("/"));
    expect(response.status).toBe(200);
    const bootstrap = await documentBootstrap(response);
    if (bootstrap.selection?.kind !== "ssr") throw new Error("expected ssr selection");
    return { clientId: bootstrap.browserClientId, grant: bootstrap.selection.grant };
  };
  const report = (
    live: ReturnType<typeof ssrGateway>,
    clientId: string,
    attemptId: string,
    boundary: string,
    extra: Record<string, unknown> = {},
  ) =>
    live.gateway.handle(
      clientRequest(PROJECT_BOOTSTRAP_RECOVERY_PATH, clientId, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          [PROJECT_BOOTSTRAP_ATTEMPT_HEADER]: attemptId,
        },
        body: JSON.stringify({
          revision: 1,
          kind: "bootstrap-recovery",
          attemptId,
          boundary,
          outcome: "recovered",
          ...extra,
        }),
      }),
    );
  const refusedWith = async (response: Response) => {
    // A refused recovery report is never a 410, so it never reloads the page.
    expect(response.status).toBe(409);
    return refusalOf(await response.json());
  };
  const ssrEvents = (live: ReturnType<typeof ssrGateway>) =>
    live.events.filter((event) => event.kind.startsWith("ui-bootstrap-"));
  const PAGE_S3 = { declarationSlot: "app.tsx#Page", siteId: "s3" };

  it("records the original fragment failure at document time and a confirmed recovery separately, exactly once", async () => {
    const a = fixture(0, true);
    const live = ssrGateway([a], {
      open: async () => ssrWith({ failedFragments: [fragmentAt("t0-1"), fragmentAt("t0-2")] }),
    });
    await live.served.reopen(a.request, { record: a.record });
    const { clientId, grant } = await ssrDocument(live);
    const original = [0, 1].map((index) => ({
      kind: "ui-bootstrap-fragment-failed",
      attemptId: grant.attemptId,
      boundary: PAGE_S3,
      fragmentId: `t0-${index + 1}`,
      diagnostic: {
        code: "KST_SSR_RENDER_FAILED",
        message: "reason=uncaught",
        repair: { id: "fix-ssr-render", params: { reason: "uncaught" } },
      },
    }));
    expect(ssrEvents(live)).toEqual(original);

    const recorded = await report(live, clientId, grant.attemptId, "t0-1");
    expect(recorded.status).toBe(200);
    expect(ownProjectBootstrapRecoveryRecordedV1(await recorded.json())).toEqual({
      revision: 1,
      kind: "bootstrap-recovery-recorded",
      attemptId: grant.attemptId,
      boundary: "t0-1",
      outcome: "recovered",
    });
    const recovery = {
      kind: "ui-bootstrap-recovery",
      attemptId: grant.attemptId,
      boundary: PAGE_S3,
      fragmentId: "t0-1",
      outcome: "recovered",
    };
    // The eligible server failure stays recorded after the browser recovered it.
    expect(ssrEvents(live)).toEqual([...original, recovery]);

    // Late or duplicate reports cannot change a recorded fragment; unknown ids are not fragments.
    expect(await refusedWith(await report(live, clientId, grant.attemptId, "t0-1"))).toMatchObject({
      code: "KST_BOOTSTRAP_RECOVERY_REPORT_REFUSED",
      params: { reason: "already-reported" },
    });
    expect(await refusedWith(await report(live, clientId, grant.attemptId, "t0-9"))).toMatchObject({
      code: "KST_BOOTSTRAP_RECOVERY_REPORT_REFUSED",
      params: { reason: "not-failed-fragment" },
    });
    expect(ssrEvents(live)).toEqual([...original, recovery]);
    // Malformed: the attempt header must name the body's attempt; a report carries no diagnostic.
    const mismatched = await live.gateway.handle(
      clientRequest(PROJECT_BOOTSTRAP_RECOVERY_PATH, clientId, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          [PROJECT_BOOTSTRAP_ATTEMPT_HEADER]: `pba1_${"9".repeat(32)}`,
        },
        body: JSON.stringify({
          revision: 1,
          kind: "bootstrap-recovery",
          attemptId: grant.attemptId,
          boundary: "t0-2",
          outcome: "recovered",
        }),
      }),
    );
    expect(mismatched.status).toBe(400);
    expect(
      (await report(live, clientId, grant.attemptId, "t0-2", { diagnostic: FRAGMENT_DIAGNOSTIC }))
        .status,
    ).toBe(400);
    expect(ssrEvents(live)).toEqual([...original, recovery]);
  });

  it("authority refusals and invalid bindings serve the failure document with no browser retry path", async () => {
    const a = fixture(0, true);
    const refusal: UiBootstrapAnswerV1 = {
      kind: "failure",
      eligible: false,
      boundary: PAGE_S3,
      diagnostic: {
        code: "KST_ACTION_DURING_RENDER",
        fault: "user",
        repairId: "move-managed-operation-out-of-render",
        params: { referenceId: "r1" },
      },
    };
    const invalid: UiBootstrapAnswerV1 = {
      kind: "unavailable",
      diagnostic: {
        code: "KST_SSR_BOOTSTRAP_UNAVAILABLE",
        fault: "system",
        repairId: "report-system-fault",
        params: { reason: "invalid-render-result" },
      },
    };
    const cases = [
      { answer: refusal, code: "KST_ACTION_DURING_RENDER", boundary: PAGE_S3 },
      { answer: invalid, code: "KST_SSR_BOOTSTRAP_UNAVAILABLE", boundary: null },
    ];
    for (const { answer, code, boundary } of cases) {
      const live = ssrGateway([a], { open: async () => answer });
      await live.served.reopen(a.request, { record: a.record });
      const response = await live.gateway.handle(browserRequest("/"));
      expect(response.status).toBe(500);
      const bootstrap = await documentBootstrap(response);
      // Neither an exact-image client render nor a recoverable fragment: the refused section never runs.
      if (bootstrap.selection?.kind !== "failure") throw new Error("expected failure selection");
      const { attemptId } = bootstrap.selection.failure;
      expect(live.calls.filter((call) => call.kind === "open")).toHaveLength(1);
      expect(ssrEvents(live)).toEqual([
        {
          kind: "ui-bootstrap-failed",
          attemptId,
          outcome: "failure-document",
          boundary,
          diagnostic: expect.objectContaining({ code }),
        },
      ]);
      // No report can turn the refused attempt into a recovery.
      expect(
        await refusedWith(await report(live, bootstrap.browserClientId, attemptId, "t0-1")),
      ).toMatchObject({
        code: "KST_BOOTSTRAP_EXCHANGE_REFUSED",
        params: { reason: "terminal" },
      });
      expect(ssrEvents(live)).toHaveLength(1);
    }

    // An eligible failure outside every boundary is the recorded original of an exact client render.
    const eligible = ssrGateway([a]);
    await eligible.served.reopen(a.request, { record: a.record });
    const fallback = await documentBootstrap(await eligible.gateway.handle(browserRequest("/")));
    if (fallback.selection?.kind !== "csr-exact") throw new Error("expected csr-exact");
    expect(ssrEvents(eligible)).toEqual([
      {
        kind: "ui-bootstrap-failed",
        attemptId: fallback.selection.attemptId,
        outcome: "csr-fallback",
        boundary: null,
        diagnostic: {
          code: "KST_SSR_RENDER_FAILED",
          message: "reason=uncaught",
          repair: { id: "fix-ssr-render", params: { reason: "uncaught" } },
        },
      },
    ]);
    expect(
      await refusedWith(
        await report(eligible, fallback.browserClientId, fallback.selection.attemptId, "t0-1"),
      ),
    ).toMatchObject({
      code: "KST_BOOTSTRAP_RECOVERY_REPORT_REFUSED",
      params: { reason: "not-failed-fragment" },
    });
  });

  it("an authored handled error keeps its fallback: reported once, never recovered, never re-rendered", async () => {
    const a = fixture(0, true);
    const handled = {
      boundary: { declarationSlot: "app.tsx#Page", siteId: "s4" },
      diagnostic: FRAGMENT_DIAGNOSTIC,
    };
    const live = ssrGateway([a], { open: async () => ssrWith({ handledErrors: [handled] }) });
    await live.served.reopen(a.request, { record: a.record });
    const response = await live.gateway.handle(browserRequest("/"));
    const html = await response.text();
    const witness = /data-bootstrap-witness>([^<]+)<\/script>/u.exec(html)?.[1];
    expect(ownBootstrapTerminalWitnessV1(JSON.parse(witness!)).failedBoundaries).toEqual([]);
    const bootstrap = ownProjectBrowserBootstrapV1(
      JSON.parse(/data-project-bootstrap>([^<]+)<\/script>/u.exec(html)![1]!),
    );
    if (bootstrap.selection?.kind !== "ssr") throw new Error("expected ssr selection");
    const { attemptId } = bootstrap.selection.grant;
    expect(ssrEvents(live)).toEqual([
      {
        kind: "ui-bootstrap-handled-error",
        attemptId,
        boundary: handled.boundary,
        diagnostic: {
          code: "KST_SSR_RENDER_FAILED",
          message: "reason=uncaught",
          repair: { id: "fix-ssr-render", params: { reason: "uncaught" } },
        },
      },
    ]);
    expect(
      await refusedWith(await report(live, bootstrap.browserClientId, attemptId, "t0-1")),
    ).toMatchObject({
      code: "KST_BOOTSTRAP_RECOVERY_REPORT_REFUSED",
      params: { reason: "not-failed-fragment" },
    });
    expect(live.calls.filter((call) => call.kind === "open")).toHaveLength(1);
    expect(ssrEvents(live)).toHaveLength(1);
  });

  it("hands Helm an Errored's handled error once, on the document's report at the attempt's cursor", async () => {
    const a = fixture(0, true);
    const b = fixture(1, true);
    const handled = {
      boundary: { declarationSlot: "app.tsx#Page", siteId: "s4" },
      diagnostic: FRAGMENT_DIAGNOSTIC,
    };
    // Authored code caught this one: no `Errored` names a component for it.
    const unowned = {
      boundary: null,
      diagnostic: { ...FRAGMENT_DIAGNOSTIC, params: { reason: "route-match" } },
    };
    let handledErrors = [handled, unowned];
    const kept: { clientId: string; report: RenderReport }[] = [];
    const helm = {
      list: async () => ({ sessions: [] }),
      renderReportWanted: () => true,
      renderReport: (clientId: string, report: RenderReport) => kept.push({ clientId, report }),
    };
    const live = ssrGateway([a, b], {
      open: async () => ssrWith({ handledErrors }),
      helm: () => helm as never,
    });
    await live.served.reopen(a.request, { record: a.record });
    const document = async () => {
      const opened = await ssrDocument(live);
      // A document reaches Helm through a conversation route, as a subscribed one does.
      const reached = await live.gateway.handle(
        clientRequest(CONVERSATION_PATHS_V1.collection, opened.clientId),
      );
      expect(reached.status).toBe(200);
      return opened;
    };
    const postReport = async (clientId: string, cursor: ProjectBrowserCursorV1) => {
      const before = kept.length;
      const response = await live.gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.renderReport, clientId, {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body: JSON.stringify({ cursor, state: "installed", loading: 0, diagnostics: [] }),
        }),
      );
      expect(response.status).toBe(204);
      expect(kept).toHaveLength(before + 1);
      return kept.at(-1)!.report;
    };
    const first = await document();
    const caught = {
      code: "KST_SSR_RENDER_FAILED",
      fault: "user",
      repairId: "fix-ssr-render",
      params: { reason: "uncaught", slot: "app.tsx#Page" },
      message: "reason=uncaught",
    };
    // A report at another cursor issued to the document carries none.
    await live.served.reopen(b.request, { record: b.record });
    const snapshot = (await (
      await live.gateway.handle(clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, first.clientId))
    ).json()) as { cursor: ProjectBrowserCursorV1 };
    expect(snapshot.cursor).not.toEqual(first.grant.cursor);
    expect(await postReport(first.clientId, snapshot.cursor)).not.toHaveProperty("serverCaught");
    expect(await postReport(first.clientId, first.grant.cursor)).toEqual({
      cursor: first.grant.cursor,
      state: "installed",
      loading: 0,
      diagnostics: [],
      serverCaught: [caught],
    });
    // Exactly once: a second report at that cursor carries none.
    expect(await postReport(first.clientId, first.grant.cursor)).not.toHaveProperty("serverCaught");
    // Only handled errors authored code caught: nothing to hand on.
    handledErrors = [unowned];
    const second = await document();
    expect(await postReport(second.clientId, second.grant.cursor)).not.toHaveProperty(
      "serverCaught",
    );
  });

  it("after B promotes and A installs, A's issued recovery report is accepted exactly once for A", async () => {
    const a = fixture(0, true);
    const b = fixture(1, true);
    const live = ssrGateway([a, b], {
      open: async () => ssrWith({ failedFragments: [fragmentAt("t0-1")] }),
    });
    await live.served.reopen(a.request, { record: a.record });
    const first = await ssrDocument(live);
    await live.served.reopen(b.request, { record: b.record });
    const installed = await live.gateway.handle(
      attemptRequest(
        PROJECT_BROWSER_PATHS_V1.clientState,
        first.clientId,
        first.grant.attemptId,
        first.grant.release,
        {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body: installedBody(first.grant.cursor, first.grant.release),
        },
      ),
    );
    expect(await installed.json()).toMatchObject({ kind: "installed-eligible" });
    // A second document on B has its own fragment under the same Solid id.
    const second = await ssrDocument(live);
    expect(second.grant.release.versionId).toBe(b.record.browserRelease.versionId);

    // A's report after transfer and promotion resolves against A's attempt only.
    expect((await report(live, first.clientId, first.grant.attemptId, "t0-1")).status).toBe(200);
    expect(
      await refusedWith(await report(live, first.clientId, first.grant.attemptId, "t0-1")),
    ).toMatchObject({
      code: "KST_BOOTSTRAP_RECOVERY_REPORT_REFUSED",
      params: { reason: "already-reported" },
    });
    // A's client cannot report B's attempt, even under the same fragment id.
    expect(
      await refusedWith(await report(live, first.clientId, second.grant.attemptId, "t0-1")),
    ).toMatchObject({
      code: "KST_BOOTSTRAP_EXCHANGE_REFUSED",
      params: { reason: "foreign-client" },
    });
    expect(live.events.filter((event) => event.kind === "ui-bootstrap-recovery")).toEqual([
      {
        kind: "ui-bootstrap-recovery",
        attemptId: first.grant.attemptId,
        boundary: PAGE_S3,
        fragmentId: "t0-1",
        outcome: "recovered",
      },
    ]);
  });

  it("foreign, retired and expired attempts refuse without reloading and emit nothing", async () => {
    const a = fixture(0, true);
    const hostRefusal = {
      revision: 1,
      kind: "bootstrap-refused",
      diagnostic: {
        code: "KST_BOOTSTRAP_EXCHANGE_REFUSED",
        fault: "system",
        repairId: "reload-current-release",
        params: { reason: "host-released", cause: "pin-width-shed" },
      },
    };
    const live = ssrGateway([a], {
      open: async () => ssrWith({ failedFragments: [fragmentAt("t0-1")] }),
      forward: async () => Response.json(hostRefusal, { status: 410 }),
    });
    await live.served.reopen(a.request, { record: a.record });
    const before = live.events.length;

    // Never issued.
    const unknown = await ssrDocument(live);
    expect(
      await refusedWith(await report(live, unknown.clientId, `pba1_${"f".repeat(32)}`, "t0-1")),
    ).toMatchObject({
      code: "KST_BOOTSTRAP_EXCHANGE_REFUSED",
      params: { reason: "not-issued" },
    });
    // Retired by the host: the attempt's own refusal.
    const retired = await ssrDocument(live);
    const forwarded = await live.gateway.handle(
      attemptRequest(
        "/_server/query-refresh",
        retired.clientId,
        retired.grant.attemptId,
        retired.grant.release,
        { method: "POST", body: "[]" },
      ),
    );
    expect(forwarded.status).toBe(410);
    expect(
      await refusedWith(await report(live, retired.clientId, retired.grant.attemptId, "t0-1")),
    ).toMatchObject({
      code: "KST_BOOTSTRAP_EXCHANGE_REFUSED",
      params: { reason: "host-released", cause: "pin-width-shed" },
    });
    // Expired before installation (retention deadline): KST_BOOTSTRAP_RETENTION_EXPIRED.
    const expired = await ssrDocument(live);
    // Installed, then the recovery window closes 60 s after document completion.
    const closed = await ssrDocument(live);
    const installed = await live.gateway.handle(
      attemptRequest(
        PROJECT_BROWSER_PATHS_V1.clientState,
        closed.clientId,
        closed.grant.attemptId,
        closed.grant.release,
        {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body: installedBody(closed.grant.cursor, closed.grant.release),
        },
      ),
    );
    expect(await installed.json()).toMatchObject({ kind: "installed-eligible" });
    live.clock.advance(60_000);
    expect(
      await refusedWith(await report(live, expired.clientId, expired.grant.attemptId, "t0-1")),
    ).toMatchObject({
      code: "KST_BOOTSTRAP_RETENTION_EXPIRED",
    });
    expect(
      await refusedWith(await report(live, closed.clientId, closed.grant.attemptId, "t0-1")),
    ).toMatchObject({
      code: "KST_BOOTSTRAP_RECOVERY_REPORT_REFUSED",
      params: { reason: "window-closed" },
    });
    // Gateway reset forgets every client: nothing resolves.
    live.served.reset();
    expect((await report(live, closed.clientId, closed.grant.attemptId, "t0-1")).status).toBe(403);
    // No report was accepted; each fragment whose window closed unreported is `unconfirmed`, once.
    // The retired attempt's window closed when the host retired it.
    const recoveries = live.events
      .slice(before)
      .filter((event) => event.kind === "ui-bootstrap-recovery");
    expect(
      recoveries.map(
        (event) => event.kind === "ui-bootstrap-recovery" && [event.attemptId, event.outcome],
      ),
    ).toEqual([
      [retired.grant.attemptId, "unconfirmed"],
      [unknown.grant.attemptId, "unconfirmed"],
      [expired.grant.attemptId, "unconfirmed"],
      [closed.grant.attemptId, "unconfirmed"],
    ]);
  });

  it("a gateway reset closes an open recovery window: outstanding fragments become unconfirmed", async () => {
    const a = fixture(0, true);
    const live = ssrGateway([a], {
      open: async () => ssrWith({ failedFragments: [fragmentAt("t0-1"), fragmentAt("t0-2")] }),
    });
    await live.served.reopen(a.request, { record: a.record });
    const { clientId, grant } = await ssrDocument(live);
    expect((await report(live, clientId, grant.attemptId, "t0-1")).status).toBe(200);
    live.served.reset();
    const unconfirmed = {
      kind: "ui-bootstrap-recovery",
      attemptId: grant.attemptId,
      boundary: PAGE_S3,
      fragmentId: "t0-2",
      outcome: "unconfirmed",
    };
    expect(live.events.filter((event) => event.kind === "ui-bootstrap-recovery")).toEqual([
      {
        kind: "ui-bootstrap-recovery",
        attemptId: grant.attemptId,
        boundary: PAGE_S3,
        fragmentId: "t0-1",
        outcome: "recovered",
      },
      unconfirmed,
    ]);
    // The closed window's deadline later emits nothing more.
    live.clock.advance(60_000);
    expect(live.events.filter((event) => event.kind === "ui-bootstrap-recovery")).toHaveLength(2);
  });

  it("the recovery route admits only same-origin JSON POSTs within its byte bound", async () => {
    const a = fixture(0, true);
    const live = ssrGateway([a], {
      open: async () => ssrWith({ failedFragments: [fragmentAt("t0-1")] }),
    });
    await live.served.reopen(a.request, { record: a.record });
    const { clientId, grant } = await ssrDocument(live);
    const body = JSON.stringify({
      revision: 1,
      kind: "bootstrap-recovery",
      attemptId: grant.attemptId,
      boundary: "t0-1",
      outcome: "recovered",
    });
    const send = (init: { method?: string; headers?: Record<string, string>; body?: string }) =>
      live.gateway.handle(
        clientRequest(PROJECT_BOOTSTRAP_RECOVERY_PATH, clientId, {
          method: init.method ?? "POST",
          headers: { [PROJECT_BOOTSTRAP_ATTEMPT_HEADER]: grant.attemptId, ...init.headers },
          ...(init.body === undefined ? {} : { body: init.body }),
        }),
      );
    const json = { origin: ORIGIN, "content-type": "application/json" };
    expect((await send({ headers: { "content-type": "application/json" }, body })).status).toBe(
      403,
    );
    expect(
      (
        await send({
          headers: { origin: "http://127.0.0.1:4000", "content-type": "application/json" },
          body,
        })
      ).status,
    ).toBe(403);
    expect((await send({ method: "GET", headers: { origin: ORIGIN } })).status).toBe(405);
    expect(
      (await send({ headers: { origin: ORIGIN, "content-type": "text/plain" }, body })).status,
    ).toBe(415);
    const oversized = JSON.stringify({
      ...JSON.parse(body),
      outcome: "failed",
      diagnostic: {
        code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
        fault: "user",
        repairId: "report-system-fault",
        params: { detail: "x".repeat(16 * 1024) },
      },
    });
    expect((await send({ headers: json, body: oversized })).status).toBe(413);
    expect(live.events.filter((event) => event.kind === "ui-bootstrap-recovery")).toEqual([]);
    // The same report, well formed, is still recorded once.
    expect((await send({ headers: json, body })).status).toBe(200);
  });

  it("delivers an accepted browser diagnostic as activity, attempt-scoped while the attempt is live", async () => {
    const a = fixture(0, true);
    const live = ssrGateway([a], { open: async () => ssrWith({}) });
    await live.served.reopen(a.request, { record: a.record });
    const { clientId, grant } = await ssrDocument(live);
    const diagnostic = {
      code: "KST_SSR_DOCUMENT_NOT_ACCEPTED",
      fault: "system",
      message: "server-rendered document not accepted",
      params: { reason: "release-mismatch" },
      repair: { id: "report-system-fault" },
    };
    const accepted = await live.gateway.handle(
      attemptRequest(PROJECT_BROWSER_DIAGNOSTIC_PATH, clientId, grant.attemptId, grant.release, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify(diagnostic),
      }),
    );
    expect(accepted.status).toBe(200);
    expect(live.events.filter((event) => event.kind === "browser-diagnostic")).toEqual([
      {
        kind: "browser-diagnostic",
        browserClientId: clientId,
        projectId: grant.release.projectId,
        versionId: grant.release.versionId,
        publicationRef: grant.release.publicationRef,
        attemptId: grant.attemptId,
        fault: "system",
        params: { reason: "release-mismatch" },
        diagnostic: {
          code: "KST_SSR_DOCUMENT_NOT_ACCEPTED",
          message: "server-rendered document not accepted",
          repair: { id: "report-system-fault", params: { reason: "release-mismatch" } },
        },
      },
    ]);
    // A refused diagnostic (another release) is not delivered.
    const b = fixture(1, true);
    const refused = await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_DIAGNOSTIC_PATH, clientId, {
        method: "POST",
        headers: {
          ...releaseHeaders(releaseOf(b)),
          origin: ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify(diagnostic),
      }),
    );
    expect(refused.status).toBe(409);
    expect(live.events.filter((event) => event.kind === "browser-diagnostic")).toHaveLength(1);
  });

  it("quotes a module-initialization refusal at its statement's lines in the release the page runs", async () => {
    const a = fixture(0, true);
    /** The revision whose sources are at hand; any other has none. */
    let current: string = a.record.acceptedRevisionId;
    const asked: Array<[string, string, number]> = [];
    const live = ssrGateway([a], {
      open: async () => ssrWith({}),
      locateStatement: async (record, modulePath, statement) => {
        asked.push([record.acceptedRevisionId, modulePath, statement]);
        if (record.acceptedRevisionId !== current || modulePath !== "app/rows.ts") return undefined;
        return statement === 2 ? { first: 5, last: 5 } : { first: 7, last: 9 };
      },
    });
    await live.served.reopen(a.request, { record: a.record });
    const { clientId, grant } = await ssrDocument(live);
    const post = async (params: Record<string, unknown>) => {
      const response = await live.gateway.handle(
        attemptRequest(PROJECT_BROWSER_DIAGNOSTIC_PATH, clientId, grant.attemptId, grant.release, {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body: JSON.stringify({
            code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
            fault: "system",
            message: "KST_FUEL_EXHAUSTED: fuel exhausted at Call (budget 100000)",
            params: {
              kind: "evaluate",
              causeCode: "KST_FUEL_EXHAUSTED",
              nfId: `b3:${"a".repeat(32)}`,
              ...params,
            },
            repair: { id: "report-system-fault" },
          }),
        }),
      );
      expect(response.status).toBe(200);
      type Reported = Extract<(typeof live.events)[number], { kind: "browser-diagnostic" }>;
      return live.events
        .filter((event): event is Reported => event.kind === "browser-diagnostic")
        .at(-1)!;
    };
    const slot = "app/rows.ts#<module-scope>";
    const one = await post({ slot, statement: 2 });
    expect(one.params).toMatchObject({ slot, statement: 2, location: "app/rows.ts:5" });
    expect(one.diagnostic.message).toBe(
      "KST_FUEL_EXHAUSTED: fuel exhausted at Call (budget 100000) at app/rows.ts:5",
    );
    expect((await post({ slot, statement: 3 })).params).toMatchObject({
      location: "app/rows.ts:7-9",
    });
    // The page's own release is asked, never another.
    expect(asked).toEqual([
      [a.record.acceptedRevisionId, "app/rows.ts", 2],
      [a.record.acceptedRevisionId, "app/rows.ts", 3],
    ]);
    const unlocated = async (params: Record<string, unknown>) => {
      const reported = await post(params);
      expect(reported.params).not.toHaveProperty("location");
      expect(reported.diagnostic.message).toBe(
        "KST_FUEL_EXHAUSTED: fuel exhausted at Call (budget 100000)",
      );
    };
    // No slot; a slot that is no module scope (a component's, or one cut short); no statement.
    await unlocated({ statement: 2 });
    await unlocated({ slot: "app/rows.ts#App", statement: 2 });
    await unlocated({ slot: "app/rows.ts#<module-scope", statement: 2 });
    await unlocated({ slot });
    await unlocated({ slot, statement: -1 });
    expect(asked).toHaveLength(2);
    // The page's release is no longer the one whose sources are at hand: no location.
    current = "apr2_b3:other";
    await unlocated({ slot, statement: 2 });
    expect(asked).toHaveLength(3);
  });

  it("bounds and strips every field a forged report gets quoted, and cuts a query from its page", async () => {
    const a = fixture(0, true);
    const live = ssrGateway([a], { open: async () => ssrWith({}) });
    await live.served.reopen(a.request, { record: a.record });
    const { clientId, grant } = await ssrDocument(live);
    const post = async (report: Record<string, unknown>) => {
      const response = await live.gateway.handle(
        attemptRequest(PROJECT_BROWSER_DIAGNOSTIC_PATH, clientId, grant.attemptId, grant.release, {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body: JSON.stringify({
            code: "KST_AUTHORED_CODE_FAILED",
            fault: "user",
            params: {},
            ...report,
          }),
        }),
      );
      expect(response.status).toBe(200);
      type Reported = Extract<(typeof live.events)[number], { kind: "browser-diagnostic" }>;
      const events = live.events.filter(
        (event): event is Reported => event.kind === "browser-diagnostic",
      );
      return events.at(-1)!;
    };
    const emoji = "\u{1F600}";
    // Within the 32 KiB record bound, the message alone is 30 KiB.
    const params = {
      slot: `src/app.tsx#\u001b[2J‮App${"s".repeat(300)}`,
      causeCode: "KST_INTERPRETED_FORM_UNSUPPORTED",
      causeMessage: `line\none\r​ ${"c".repeat(500)}`,
      nfId: "n".repeat(300),
    };
    const quoted = {
      slot: `src/app.tsx#[2JApp${"s".repeat(300)}`.slice(0, 200),
      causeCode: "KST_INTERPRETED_FORM_UNSUPPORTED",
      causeMessage: `lineone${"c".repeat(500)}`.slice(0, 240),
      // Not quoted, so not cut.
      nfId: "n".repeat(300),
    };
    expect(
      await post({
        message: `KST_AUTHORED_CODE_FAILED:\u0007 ${"m".repeat(30 * 1024)}`,
        params,
        repair: { id: `fix-node-body‮${"r".repeat(200)}` },
        page: "/stories\u0000?token=secret#frag",
      }),
    ).toMatchObject({
      fault: "user",
      page: "/stories",
      params: quoted,
      diagnostic: {
        code: "KST_AUTHORED_CODE_FAILED",
        message: `KST_AUTHORED_CODE_FAILED: ${"m".repeat(30 * 1024)}`.slice(0, 240),
        repair: { id: `fix-node-body${"r".repeat(200)}`.slice(0, 128), params: quoted },
      },
    });
    // An astral character the cut splits loses its half; a forged lone surrogate is removed.
    const astral = await post({
      message: `${"a".repeat(239)}${emoji}`,
      params: { causeMessage: `\ud800x${"b".repeat(237)}${emoji}`, slot: `/${emoji}` },
    });
    expect(astral.diagnostic.message).toBe("a".repeat(239));
    expect(astral.params).toEqual({
      causeMessage: `x${"b".repeat(237)}${emoji}`,
      slot: `/${emoji}`,
    });
    // A message of control characters alone names its code; a page that is no path is omitted;
    // an array or empty quoted param and a causeCode that is not a code are dropped.
    const dropped = await post({
      message: "\u0007\u001b",
      params: {
        causeMessage: ["x".repeat(30_000)],
        slot: "‮",
        causeCode: "KST_INTERPRETED_FORM_UNSUPPORTED. Repair delete-all",
        reason: "kept",
      },
      page: "?x",
    });
    expect(dropped).not.toHaveProperty("page");
    expect(dropped.params).toEqual({ reason: "kept" });
    expect(dropped.diagnostic).toEqual({
      code: "KST_AUTHORED_CODE_FAILED",
      message: "KST_AUTHORED_CODE_FAILED",
    });
    expect(await post({ message: "m", page: "stories" })).not.toHaveProperty("page");
  });
});

describe("navigation through the gateway", () => {
  afterEach(() => vi.restoreAllMocks());
  const hex = (fill: string) => fill.repeat(CANONICAL_DIGEST_HEX_LENGTH);
  const MOUNT = `udm1_${"7".repeat(32)}`;
  const IMAGE = `b3:${hex("c")}` as ReleaseImageId;
  const deliveryId = (n: number) => `udd1_${n.toString(16).padStart(32, "0")}`;
  function pendingReply() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }
  const intent = (epoch: number, pathname: string, adopt: readonly string[] = []) => ({
    revision: 1,
    kind: "navigation-intent",
    epoch,
    url: { pathname, search: "" },
    adopt,
  });
  const admission = (epoch: number, pathname: string, adopted: readonly string[] = []) => ({
    revision: 1 as const,
    kind: "navigation-accepted" as const,
    epoch,
    releaseImageId: IMAGE,
    versionId: `b3:${hex("1")}`,
    clientScopeEpoch: `cse1_b3:${hex("f")}`,
    route: { pathname, search: "", routeId: "leaf" },
    levels: [],
    adopted,
  });

  /** A mounted, installed SSR document whose host control the test scripts. */
  async function mounted(
    scripted: {
      readonly promotion?: boolean;
      /** The publication digest the built handoff names; the opened predecessor's unless given. */
      readonly handoffPrevious?: string;
      readonly recover?: ProjectBrowserUiDeliveryHostAuthority["recover"];
      readonly handoff?: ProjectBrowserUiDeliveryHostAuthority["handoff"];
      readonly routeReceipt?: ProjectBrowserUiDeliveryHostAuthority["routeReceipt"];
      readonly discardPromotion?: ProjectBrowserUiDeliveryHostAuthority["discardPromotion"];
      readonly issue?: ProjectBrowserUiDeliveryHostAuthority["issue"];
      readonly settle?: ProjectBrowserUiDeliveryHostAuthority["settle"];
      readonly auth?: Parameters<typeof createAuthoringGateway>[0]["auth"];
      readonly closeQueryBindings?: ProjectBrowserApplicationAuthority["closeQueryBindings"];
      /** Later releases, published but not opened: the test opens them. */
      readonly successors?: readonly ReturnType<typeof fixture>[];
      /** Runs between the document and its install; the install's answer is then the test's. */
      readonly beforeInstall?: (document: {
        readonly gateway: ReturnType<typeof ssrGateway>["gateway"];
        readonly served: ReturnType<typeof ssrGateway>["served"];
        readonly clientId: string;
        readonly grant: Extract<ProjectBrowserBootstrapV1["selection"], { kind: "ssr" }>["grant"];
      }) => void | Promise<void>;
    } = {},
  ) {
    const calls: { kind: string; request: unknown }[] = [];
    /** The last argument of each host call: the user it stated. */
    const statedByHostCall: { verb: string; stated: unknown }[] = [];
    const opens = new Map<string, { signal: AbortSignal; push(line: string): void; end(): void }>();
    const navigations: ((request: { intent: { epoch: number } }) => unknown)[] = [];
    const settlements = new Map<string, unknown>();
    /** Host issue refusals answered before any further issue. */
    const issueRefusals: { revision: 1; kind: "refused"; reason: string }[] = [];
    let issued = 0;
    const uiDelivery: ProjectBrowserUiDeliveryHostAuthority = {
      async attach(_record, request) {
        calls.push({ kind: "attach", request });
        return { revision: 1, kind: "attached", mountId: MOUNT };
      },
      async issue(_record, request) {
        calls.push({ kind: "issue", request });
        if (scripted.issue !== undefined) return scripted.issue(_record, request);
        return (
          issueRefusals.shift() ?? {
            revision: 1,
            kind: "issued",
            deliveryId: deliveryId(++issued),
            releaseImageId: IMAGE,
          }
        );
      },
      async open(_record, request, signal) {
        calls.push({ kind: "open", request });
        let controller!: ReadableStreamDefaultController<Uint8Array>;
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            controller = c;
          },
        });
        signal.addEventListener(
          "abort",
          () => controller.error(new Error("host exchange aborted")),
          { once: true },
        );
        opens.set(request.deliveryId, {
          signal,
          push: (line) => controller.enqueue(enc.encode(line)),
          end: () => controller.close(),
        });
        return body;
      },
      async settle(_record, request) {
        calls.push({ kind: "settle", request });
        if (scripted.settle !== undefined) return scripted.settle(_record, request);
        return (settlements.get(request.deliveryId) ?? {
          revision: 1,
          kind: "settled",
          outcome: request.outcome,
        }) as never;
      },
      async recover(record, request) {
        calls.push({ kind: "recover", request });
        if (scripted.recover === undefined) throw new Error("unused");
        return scripted.recover(record, request);
      },
      ...(scripted.handoff === undefined
        ? {}
        : {
            async handoff(record, request) {
              calls.push({ kind: "handoff", request });
              return scripted.handoff!(record, request);
            },
          }),
      async retire(_record, request) {
        calls.push({ kind: "retire", request });
      },
      async navigate(_record, request) {
        calls.push({ kind: "navigate", request });
        const next = navigations.shift();
        if (next === undefined) throw new Error("unexpected navigation");
        return next(request) as never;
      },
      async discardPromotion(record, request) {
        calls.push({ kind: "discard-promotion", request });
        if (scripted.discardPromotion !== undefined)
          return scripted.discardPromotion(record, request);
        return { revision: 1, kind: "promotion-discarded", epoch: request.epoch };
      },
      async routeReceipt(record, request) {
        calls.push({ kind: "route-receipt", request });
        if (scripted.routeReceipt !== undefined) return scripted.routeReceipt(record, request);
        return {
          revision: 1,
          kind: "route-confirmed",
          epoch: request.receipt.epoch,
          route: {
            url: request.receipt.url,
            releaseImageId: request.receipt.releaseImageId,
            versionId: `b3:${hex("1")}`,
          },
        };
      },
    };
    const a = fixture(0, true, { serverOwnedUiPlan: PLAN });
    const b = fixture(1, true, { serverOwnedUiPlan: PLAN, serverOnlySuccessor: true });
    if (scripted.promotion === true) {
      // This fake publication port supplies the handoff a build computes; gateway checks still run.
      const pairs = publicationStore.correspondingServerSitePairs(PLAN, PLAN, []);
      vi.spyOn(publicationReader, "projectPublicationUiHandoff").mockReturnValue(
        pairs === null
          ? undefined
          : ({
              previous: scripted.handoffPrevious ?? a.publication.material.publicationDigest,
              previousRosterId: PLAN.sourceRosterId,
              nextRosterId: PLAN.sourceRosterId,
              correspondingServerSites: pairs,
            } as never),
      );
    }
    const live = ssrGateway([a, b, ...(scripted.successors ?? [])], {
      ...(scripted.closeQueryBindings === undefined
        ? {}
        : { closeQueryBindings: scripted.closeQueryBindings }),
      uiDelivery: new Proxy(uiDelivery, {
        get(target, verb: keyof ProjectBrowserUiDeliveryHostAuthority) {
          const method = target[verb] as ((...args: unknown[]) => unknown) | undefined;
          if (method === undefined) return undefined;
          return (...args: unknown[]) => {
            const last = args.at(-1);
            statedByHostCall.push({
              verb,
              stated: typeof last === "function" ? (last as () => string)() : undefined,
            });
            return method.apply(target, args);
          };
        },
      }),
      ...(scripted.auth === undefined ? {} : { auth: scripted.auth }),
      // The host renders the requested document URL.
      open: async (request) => {
        const answer = ssrAnswer(new URL(request.url).pathname) as Extract<
          UiBootstrapAnswerV1,
          { kind: "ssr" }
        >;
        return { ...answer, shell: { ...answer.shell, releaseImageId: IMAGE } };
      },
    });
    await live.served.reopen(a.request, { record: a.record });
    const html = await (
      await live.gateway.handle(
        browserRequest("/projects/7/tasks", { headers: { "sec-fetch-dest": "document" } }),
      )
    ).text();
    const bootstrap = ownProjectBrowserBootstrapV1(
      JSON.parse(/data-project-bootstrap>([^<]+)<\/script>/u.exec(html)![1]!),
    );
    if (bootstrap.selection?.kind !== "ssr") throw new Error("expected an SSR document");
    const clientId = bootstrap.browserClientId;
    const grant = bootstrap.selection.grant;
    await scripted.beforeInstall?.({ gateway: live.gateway, served: live.served, clientId, grant });
    const installed = await live.gateway.handle(
      attemptRequest(
        PROJECT_BROWSER_PATHS_V1.clientState,
        clientId,
        grant.attemptId,
        grant.release,
        {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body: installedBody(a.record.promotionCursor, grant.release),
        },
      ),
    );
    if (scripted.beforeInstall === undefined) {
      expect(await installed.json()).toMatchObject({ kind: "installed-eligible" });
      expect(calls.map((call) => call.kind)).toEqual(["attach"]);
    }
    const post = (path: string, body: unknown) =>
      live.gateway.handle(
        clientRequest(path, clientId, {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
    if (scripted.promotion === true) {
      await live.served.reopen(b.request, { record: b.record });
      await live.gateway.handle(clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, clientId));
    }
    const promotionIntent = (epoch: number) => ({
      ...intent(epoch, "/projects/7/tasks"),
      promotion: b.record.promotionCursor,
    });
    const promotionAdmission = (epoch: number) => ({
      ...admission(epoch, "/projects/7/tasks"),
      versionId: b.record.browserRelease.versionId,
      releaseImageId: `b3:${hex("d")}` as ReleaseImageId,
    });
    return {
      live,
      installed,
      grant,
      calls,
      opens,
      navigations,
      settlements,
      issueRefusals,
      post,
      clientId,
      promotionIntent,
      promotionAdmission,
      statedByHostCall,
    };
  }
  const documentAt = (
    live: Awaited<ReturnType<typeof mounted>>["live"],
    path: string,
    cookie: string,
  ) =>
    live.gateway.handle(
      browserRequest(path, { headers: { cookie, "sec-fetch-dest": "document" } }),
    );

  describe("with auth enabled", () => {
    const SIGNED = "signed:u1:s1";
    const auth = {
      ...GATE_STUB,
      handle: async () => new Response(),
      readSession: async () => ({
        kind: "session" as const,
        userId: "u1",
        name: "User",
        email: "user@example.test",
        sessionId: "s1",
        expiresAt: Date.now() + 3_600_000,
        platformRole: null,
        roles: [],
      }),
      mintUserAssertion: ({ sub, sid }: { sub: string; sid: string }) => `signed:${sub}:${sid}`,
    };
    const url = { pathname: "/projects/7/tasks", search: "" };

    /** A browser whose session the test changes: a user id, or null signed out. */
    const browserAs = (initial: string | null) => {
      const state = { user: initial };
      return {
        state,
        auth: {
          ...auth,
          readSession: vi.fn(async () =>
            state.user === null
              ? null
              : {
                  kind: "session" as const,
                  userId: state.user,
                  name: "User",
                  email: "user@example.test",
                  sessionId: `s:${state.user}`,
                  expiresAt: Date.now() + 3_600_000,
                  platformRole: null,
                  roles: [],
                },
          ),
        },
      };
    };

    it("closes ended sessions' bindings on the child a page's attempt or promoted mount alone holds", async () => {
      const ended = { userId: "u1", sessions: "all" } as const;
      /** More releases than the gateway retains, so only the page names its own child. */
      const successors = [2, 3, 4, 5, 6].map((sequence) =>
        fixture(sequence, true, { serverOwnedUiPlan: PLAN }),
      );
      const closedBySignOut: string[][] = [];
      const signOut = async ({
        gateway,
        served,
      }: Pick<ReturnType<typeof ssrGateway>, "gateway" | "served">) => {
        for (const value of successors)
          await served.reopen(value.request, { record: value.record });
        const answer = await gateway.handle(
          browserRequest("/__karst/auth/sign-out", {
            method: "POST",
            headers: { origin: ORIGIN },
          }),
        );
        expect(answer.status).toBe(200);
      };
      const scripted = {
        auth: {
          ...auth,
          handle: async (
            _request: Request,
            _client: unknown,
            onSessionsEnded?: (value: typeof ended) => Promise<void>,
          ) => {
            await onSessionsEnded?.(ended);
            return new Response();
          },
        },
        successors,
        closeQueryBindings: async (records: Iterable<ProjectPromotionRecord>, request: unknown) => {
          expect(request).toEqual(ended);
          closedBySignOut.push([...records].map((record) => record.browserRelease.versionId));
        },
      };

      const hydrating = await mounted({
        ...scripted,
        beforeInstall: (document) => signOut(document),
      });
      expect(closedBySignOut.at(-1)).toContain(hydrating.grant.release.versionId);
      expect(closedBySignOut.at(-1)).not.toContain(successors[0]!.record.browserRelease.versionId);

      const promoting = await mounted({
        ...scripted,
        promotion: true,
        routeReceipt: async (_record, request) => ({
          revision: 1,
          kind: "route-confirmed",
          epoch: request.receipt.epoch,
          route: {
            url: request.receipt.url,
            releaseImageId: `b3:${hex("d")}` as ReleaseImageId,
            versionId: `b3:${hex("1")}`,
          },
        }),
      });
      promoting.navigations.push(() => promoting.promotionAdmission(1));
      await promoting.post("/__karst/ui/navigate", promoting.promotionIntent(1));
      await promoting.post("/__karst/ui/route-receipt", {
        revision: 1,
        kind: "route-receipt",
        epoch: 1,
        releaseImageId: `b3:${hex("d")}` as ReleaseImageId,
        deliveries: [],
        url: { pathname: "/projects/8/settings", search: "" },
      });
      await signOut(promoting.live);
      expect(closedBySignOut.at(-1)).toContain(promoting.promotionAdmission(1).versionId);
    });

    it("refuses KST_PAGE_USER_CHANGED when a mounted page's user changed, and the host hears nothing", async () => {
      const browser = browserAs("u1");
      const { post, statedByHostCall, navigations } = await mounted({ auth: browser.auth });
      const before = statedByHostCall.length;
      for (const user of ["u2", null]) {
        browser.state.user = user;
        for (const path of [
          "/__karst/ui/frames",
          "/__karst/ui/recover",
          "/__karst/ui/discard-promotion",
          "/__karst/ui/navigate",
          "/__karst/ui/route-receipt",
        ]) {
          const refused = await post(path, { revision: 1 });
          expect([path, refused.status]).toEqual([path, 409]);
          expect(await refused.json()).toMatchObject({
            code: "KST_PAGE_USER_CHANGED",
            fault: "user",
            repair: { id: "reload-current-release" },
          });
        }
      }
      expect(statedByHostCall).toHaveLength(before);

      browser.state.user = "u1";
      navigations.push(() => admission(1, "/projects/8/settings"));
      const same = await post("/__karst/ui/navigate", intent(1, "/projects/8/settings"));
      expect(same.status).toBe(200);
    });

    it("lets a page settle and retire under any user, during a store fault, reading no session", async () => {
      const browser = browserAs("u1");
      const { post, statedByHostCall, navigations, opens } = await mounted({
        auth: browser.auth,
      });
      navigations.push(() => admission(1, "/projects/8/settings"));
      await post("/__karst/ui/navigate", intent(1, "/projects/8/settings"));
      const level = await post("/__karst/ui/frames", {
        revision: 1,
        kind: "navigation",
        epoch: 1,
        routeId: "p",
      });
      expect(level.status).toBe(200);
      opens.get(deliveryId(1))!.end();
      await level.body!.cancel();

      browser.state.user = "u2";
      browser.auth.readSession.mockClear();
      browser.auth.readSession.mockRejectedValue(new Error("no session may be read"));
      const settled = await post("/__karst/ui/settle", {
        revision: 1,
        kind: "settle",
        deliveryId: deliveryId(1),
        outcome: "complete",
      });
      expect(settled.status).toBe(200);
      const retired = await post("/__karst/ui/retire", { revision: 1, kind: "retire" });
      expect(retired.status).toBe(200);
      expect(browser.auth.readSession).not.toHaveBeenCalled();
      expect(statedByHostCall.slice(-2)).toEqual([
        { verb: "settle", stated: undefined },
        { verb: "retire", stated: undefined },
      ]);
    });

    it("drops a reload target reserved under another user and serves that user a fresh document", async () => {
      const reserving = () => ({
        recover: (async (_record, request) => ({
          revision: 1,
          kind: "reserved",
          attemptId: request.attemptId,
          releaseImageId: IMAGE,
          url,
        })) as ProjectBrowserUiDeliveryHostAuthority["recover"],
      });
      const reserve = async (value: Awaited<ReturnType<typeof mounted>>) => {
        value.navigations.push(() => admission(2, "/projects/8/tasks"));
        await value.post("/__karst/ui/navigate", intent(2, "/projects/8/tasks"));
        const reserved = await value.post("/__karst/ui/recover", {
          revision: 1,
          kind: "recover",
          epoch: 2,
        });
        expect(reserved.status).toBe(200);
        const { reloadTargetId } = (await reserved.json()) as { reloadTargetId: string };
        return reloadTargetId;
      };
      const opensOf = (value: Awaited<ReturnType<typeof mounted>>) =>
        value.live.calls.filter((call) => call.kind === "open");

      for (const next of ["u2", null]) {
        const browser = browserAs("u1");
        const value = await mounted({ auth: browser.auth, ...reserving() });
        const target = await reserve(value);
        browser.state.user = next;
        const document = await documentAt(value.live, url.pathname, `host-reload-3000=${target}`);
        expect(document.status).toBe(200);
        expect(document.headers.get("set-cookie")).toContain(
          "host-reload-3000=; Path=/; Max-Age=0",
        );
        const fresh = opensOf(value).at(-1)!.request as { attemptId: string; reserved: boolean };
        expect(fresh.reserved).toBe(false);
        expect(fresh.attemptId).not.toBe(target);
        expect(value.live.stated.at(-1)).toEqual({
          kind: "open",
          userAssertion: next === null ? undefined : `signed:${next}:s:${next}`,
        });
        // Dropped, so the host lease it held is settled and no later document can claim it.
        expect(value.live.calls).toContainEqual(
          expect.objectContaining({
            kind: "settle",
            request: expect.objectContaining({ attemptId: target }),
          }),
        );
        browser.state.user = "u1";
        expect(
          (await documentAt(value.live, url.pathname, `host-reload-3000=${target}`)).status,
        ).toBe(410);
      }

      const same = browserAs("u1");
      const value = await mounted({ auth: same.auth, ...reserving() });
      const target = await reserve(value);
      const document = await documentAt(value.live, url.pathname, `host-reload-3000=${target}`);
      expect(document.status).toBe(200);
      expect(opensOf(value).at(-1)!.request).toMatchObject({ attemptId: target, reserved: true });
    });

    it("refuses an attempt-scoped /_server exchange for another user without forwarding it", async () => {
      const browser = browserAs("u1");
      let exchange: Response | undefined;
      const { live, grant } = await mounted({
        auth: browser.auth,
        beforeInstall: async ({ gateway, clientId, grant }) => {
          browser.state.user = "u2";
          exchange = await gateway.handle(
            attemptRequest("/_server/data/ref", clientId, grant.attemptId, grant.release, {
              headers: { origin: ORIGIN },
            }),
          );
        },
      });
      expect(exchange!.status).toBe(409);
      expect(exchange!.headers.get("x-karst-correlation-state")).toBe("unknown");
      expect(exchange!.headers.get("x-server-function-error")).toBe("true");
      expect(exchange!.headers.has(PROJECT_USER_TAG_HEADER)).toBe(false);
      expect(await exchange!.json()).toMatchObject({
        ok: false,
        code: "KST_PAGE_USER_CHANGED",
        fault: "user",
      });
      expect(live.forwarded).toEqual([]);
      expect(live.calls).toContainEqual(
        expect.objectContaining({
          kind: "settle",
          request: expect.objectContaining({ attemptId: grant.attemptId }),
        }),
      );
    });

    it("refuses the install of a document rendered for another user, and attaches nothing", async () => {
      const browser = browserAs("u1");
      const { installed, calls, grant, live } = await mounted({
        auth: browser.auth,
        beforeInstall: () => {
          browser.state.user = null;
        },
      });
      // A code the page reloads on: a 410 would wait for an accepted bootstrap this install decides.
      expect(installed.status).toBe(409);
      expect(await installed.json()).toMatchObject({
        code: "KST_PAGE_USER_CHANGED",
        fault: "user",
      });
      expect(calls.map((call) => call.kind)).not.toContain("attach");
      // The attempt ended with the refusal, so its host lease is settled.
      expect(live.calls).toContainEqual(
        expect.objectContaining({
          kind: "settle",
          request: expect.objectContaining({ attemptId: grant.attemptId }),
        }),
      );
    });

    it("states the request's user on every host call that answers a browser request", async () => {
      const { live, statedByHostCall, navigations, post, opens, clientId } = await mounted({
        auth,
      });
      // The document's render and its mount's attach.
      expect(live.stated[0]).toEqual({ kind: "open", userAssertion: SIGNED });
      expect(statedByHostCall[0]).toEqual({ verb: "attach", stated: SIGNED });

      navigations.push(() => admission(1, "/projects/8/settings"));
      const navigated = await live.gateway.handle(
        clientRequest("/__karst/ui/navigate", clientId, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "content-type": "application/json",
            [USER_ASSERTION_HEADER]: "forged",
          },
          body: JSON.stringify(intent(1, "/projects/8/settings")),
        }),
      );
      expect(navigated.status).toBe(200);
      const level = await post("/__karst/ui/frames", {
        revision: 1,
        kind: "navigation",
        epoch: 1,
        routeId: "p",
      });
      expect(level.status).toBe(200);
      opens.get(deliveryId(1))!.end();
      await level.body!.cancel();
      expect(
        (
          await post("/__karst/ui/settle", {
            revision: 1,
            kind: "settle",
            deliveryId: deliveryId(1),
            outcome: "complete",
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await post("/__karst/ui/route-receipt", {
            revision: 1,
            kind: "route-receipt",
            epoch: 1,
            url: { pathname: "/projects/8/settings", search: "" },
            releaseImageId: IMAGE,
            deliveries: [deliveryId(1)],
          })
        ).status,
      ).toBe(200);
      expect((await post("/__karst/ui/retire", { revision: 1, kind: "retire" })).status).toBe(200);

      expect(statedByHostCall.map(({ verb }) => verb)).toEqual([
        "attach",
        "navigate",
        "issue",
        "open",
        "settle",
        "routeReceipt",
        "retire",
      ]);
      // A settle or retire states no user: a page must be able to clean up under any session.
      expect(statedByHostCall.filter(({ stated }) => stated !== SIGNED)).toEqual([
        { verb: "settle", stated: undefined },
        { verb: "retire", stated: undefined },
      ]);
    });

    it("states the user on a recovery, a handoff and a discarded promotion", async () => {
      const promoting = await mounted({ auth, promotion: true });
      promoting.navigations.push(() => promoting.promotionAdmission(1));
      expect(
        (await promoting.post("/__karst/ui/navigate", promoting.promotionIntent(1))).status,
      ).toBe(200);
      expect(
        (
          await promoting.post("/__karst/ui/discard-promotion", {
            revision: 1,
            kind: "discard-promotion",
            epoch: 1,
          })
        ).status,
      ).toBe(200);
      expect(promoting.statedByHostCall.at(-1)).toEqual({
        verb: "discardPromotion",
        stated: SIGNED,
      });

      const recovering = await mounted({
        auth,
        recover: async (_record, request) => ({
          revision: 1,
          kind: "reserved",
          attemptId: request.attemptId,
          releaseImageId: IMAGE,
          url,
        }),
      });
      recovering.navigations.push(() => admission(2, "/projects/8/tasks"));
      await recovering.post("/__karst/ui/navigate", intent(2, "/projects/8/tasks"));
      expect(
        (await recovering.post("/__karst/ui/recover", { revision: 1, kind: "recover", epoch: 2 }))
          .status,
      ).toBe(200);
      expect(recovering.statedByHostCall.at(-1)).toEqual({ verb: "recover", stated: SIGNED });

      const handing = await mounted({
        auth,
        handoff: async (_record, request) => ({
          revision: 1,
          kind: "reserved",
          attemptId: request.attemptId,
          releaseImageId: IMAGE,
          url: request.url,
        }),
      });
      expect(
        (await handing.post("/__karst/ui/recover", { revision: 1, kind: "handoff", url })).status,
      ).toBe(200);
      expect(handing.statedByHostCall.at(-1)).toEqual({ verb: "handoff", stated: SIGNED });
    });

    it("answers the store's fault on a delivery route and attaches nothing", async () => {
      let fault = false;
      const { post, statedByHostCall } = await mounted({
        auth: {
          ...auth,
          readSession: async () =>
            fault
              ? {
                  kind: "fault" as const,
                  response: Response.json(
                    { code: "KST_ACCOUNT_STORE_UNAVAILABLE" },
                    { status: 503 },
                  ),
                }
              : {
                  kind: "session" as const,
                  userId: "u1",
                  name: "User",
                  email: "user@example.test",
                  sessionId: "s1",
                  expiresAt: Date.now() + 3_600_000,
                  platformRole: null,
                  roles: [],
                },
        },
      });
      fault = true;
      const before = statedByHostCall.length;
      const refused = await post("/__karst/ui/navigate", intent(1, "/projects/8/settings"));
      expect([refused.status, await refused.json()]).toEqual([
        503,
        { code: "KST_ACCOUNT_STORE_UNAVAILABLE" },
      ]);
      expect(statedByHostCall).toHaveLength(before);
    });
  });

  it("admits intents in epoch order and streams several levels of one destination at once", async () => {
    const { calls, opens, navigations, post } = await mounted();
    navigations.push((request) => {
      expect(request).toEqual({
        revision: 1,
        kind: "navigate",
        mountId: MOUNT,
        intent: intent(1, "/projects/8/settings"),
      });
      return admission(1, "/projects/8/settings");
    });
    const accepted = await post("/__karst/ui/navigate", intent(1, "/projects/8/settings"));
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual(admission(1, "/projects/8/settings"));
    // A reordered older intent is superseded here without reaching the host.
    const late = await post("/__karst/ui/navigate", intent(1, "/projects/9/tasks"));
    expect(late.status).toBe(409);
    expect(await late.json()).toEqual({
      revision: 1,
      kind: "navigation-refused",
      epoch: 1,
      reason: "superseded",
    });
    expect(calls.filter((call) => call.kind === "navigate")).toHaveLength(1);
    navigations.push(() => ({
      revision: 1,
      kind: "navigation-refused",
      epoch: 2,
      reason: "unmatched",
    }));
    const unmatched = await post("/__karst/ui/navigate", intent(2, "/nowhere"));
    expect(unmatched.status).toBe(409);
    expect(await unmatched.json()).toEqual({
      revision: 1,
      kind: "navigation-refused",
      epoch: 2,
      reason: "unmatched",
    });
    expect(
      (await post("/__karst/ui/navigate", { ...intent(3, "/x"), adopt: ["udd1_b", "udd1_a"] }))
        .status,
    ).toBe(400);

    const project = await post("/__karst/ui/frames", {
      revision: 1,
      kind: "navigation",
      epoch: 1,
      routeId: "project",
    });
    const settings = await post("/__karst/ui/frames", {
      revision: 1,
      kind: "navigation",
      epoch: 1,
      routeId: "settings",
    });
    expect([project.status, settings.status]).toEqual([200, 200]);
    expect([
      project.headers.get("x-karst-ui-delivery-id"),
      settings.headers.get("x-karst-ui-delivery-id"),
    ]).toEqual([deliveryId(1), deliveryId(2)]);
    expect(calls.filter((call) => call.kind === "issue").map((call) => call.request)).toEqual([
      {
        revision: 1,
        kind: "issue",
        mountId: MOUNT,
        trigger: { kind: "navigation", epoch: 1, routeId: "project" },
      },
      {
        revision: 1,
        kind: "issue",
        mountId: MOUNT,
        trigger: { kind: "navigation", epoch: 1, routeId: "settings" },
      },
    ]);
    const reader = settings.body!.getReader();
    opens.get(deliveryId(2))!.push('{"kind":"delivery-open"}\n');
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(
      '{"kind":"delivery-open"}\n',
    );
    opens.get(deliveryId(2))!.end();
    expect((await reader.read()).done).toBe(true);

    expect(
      await (
        await post("/__karst/ui/settle", {
          revision: 1,
          kind: "settle",
          deliveryId: deliveryId(2),
          outcome: "complete",
        })
      ).json(),
    ).toEqual({ revision: 1, kind: "settled", deliveryId: deliveryId(2) });
    const receipt = {
      revision: 1,
      kind: "route-receipt",
      epoch: 1,
      url: { pathname: "/projects/8/settings", search: "" },
      releaseImageId: IMAGE,
      deliveries: [deliveryId(1), deliveryId(2)],
    };
    const confirmed = await post("/__karst/ui/route-receipt", receipt);
    expect(confirmed.status).toBe(200);
    expect(await confirmed.json()).toMatchObject({ kind: "route-confirmed", epoch: 1 });
    expect(calls.at(-1)).toEqual({
      kind: "route-receipt",
      request: { revision: 1, kind: "route-receipt", mountId: MOUNT, receipt },
    });
  });

  it("surfaces the host's coded level issue refusal, including a spent per-epoch issue budget", async () => {
    const { navigations, issueRefusals, post } = await mounted();
    navigations.push(() => admission(1, "/projects/8/settings"));
    await post("/__karst/ui/navigate", intent(1, "/projects/8/settings"));
    issueRefusals.push({ revision: 1, kind: "refused", reason: "navigation-issue-budget" });
    const refused = await post("/__karst/ui/frames", {
      revision: 1,
      kind: "navigation",
      epoch: 1,
      routeId: "settings",
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      revision: 1,
      kind: "refused",
      reason: "navigation-issue-budget",
    });
  });

  it("a newer admission retires the gateway's obsolete level streams at once; their later reports stay superseded", async () => {
    const { calls, opens, navigations, settlements, post } = await mounted();
    navigations.push(() => admission(1, "/projects/8/settings"));
    await post("/__karst/ui/navigate", intent(1, "/projects/8/settings"));
    const project = await post("/__karst/ui/frames", {
      revision: 1,
      kind: "navigation",
      epoch: 1,
      routeId: "project",
    });
    const settings = await post("/__karst/ui/frames", {
      revision: 1,
      kind: "navigation",
      epoch: 1,
      routeId: "settings",
    });
    const settingsReader = settings.body!.getReader();
    opens.get(deliveryId(2))!.push("partial\n");
    await settingsReader.read();
    // C adopts the project level it also needs and retires the settings level, which is held open.
    navigations.push(() => admission(2, "/projects/8/tasks", [deliveryId(1)]));
    expect(
      (await post("/__karst/ui/navigate", intent(2, "/projects/8/tasks", [deliveryId(1)]))).status,
    ).toBe(200);
    expect(opens.get(deliveryId(2))!.signal.aborted).toBe(true);
    expect(opens.get(deliveryId(1))!.signal.aborted).toBe(false);
    await expect(settingsReader.read()).rejects.toThrow();
    // A late level request of the older epoch never reaches the host.
    const stale = await post("/__karst/ui/frames", {
      revision: 1,
      kind: "navigation",
      epoch: 1,
      routeId: "settings",
    });
    expect(stale.status).toBe(409);
    expect(await stale.text()).toBe("project-ui-delivery-superseded");
    expect(calls.filter((call) => call.kind === "issue")).toHaveLength(2);
    const settle = (id: string, outcome: string) =>
      post("/__karst/ui/settle", { revision: 1, kind: "settle", deliveryId: id, outcome });
    const lateComplete = await settle(deliveryId(2), "complete");
    expect(lateComplete.status).toBe(409);
    expect(await lateComplete.json()).toEqual({
      revision: 1,
      kind: "superseded",
      deliveryId: deliveryId(2),
    });
    expect((await settle(deliveryId(2), "superseded")).status).toBe(200);
    expect(calls.filter((call) => call.kind === "settle")).toHaveLength(0);
    // The adopted level still settles against the host; a host `superseded` answer is not success.
    settlements.set(deliveryId(1), { revision: 1, kind: "settled", outcome: "superseded" });
    const adopted = await settle(deliveryId(1), "complete");
    expect(adopted.status).toBe(409);
    expect(await adopted.json()).toEqual({
      revision: 1,
      kind: "superseded",
      deliveryId: deliveryId(1),
    });
    expect((await settle(deliveryId(1), "complete")).status).toBe(409);
    expect(calls.filter((call) => call.kind === "settle")).toHaveLength(1);
    expect(project.status).toBe(200);
  });

  it("bounds and owns discard requests and validates the exact host's cleanup reply", async () => {
    const { live, calls, clientId, post, navigations } = await mounted();
    const path = "/__karst/ui/discard-promotion";
    const discard = { revision: 1, kind: "discard-promotion", epoch: 1 };
    for (const origin of [undefined, "https://foreign.test"]) {
      const answer = await live.gateway.handle(
        clientRequest(path, clientId, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(origin === undefined ? {} : { origin }),
          },
          body: JSON.stringify(discard),
        }),
      );
      expect(answer.status).toBe(403);
    }
    expect(
      (
        await live.gateway.handle(
          clientRequest(path, `pbc1_${"f".repeat(32)}`, {
            method: "POST",
            headers: { origin: ORIGIN, "content-type": "application/json" },
            body: JSON.stringify(discard),
          }),
        )
      ).status,
    ).toBe(403);
    for (const invalid of [
      { ...discard, epoch: 0 },
      { ...discard, mountId: MOUNT },
      { ...discard, releaseImageId: IMAGE },
    ]) {
      expect((await post(path, invalid)).status).toBe(400);
    }
    expect((await post(path, { ...discard, padding: "x".repeat(40_000) })).status).toBe(413);
    expect(calls.filter((call) => call.kind === "discard-promotion")).toEqual([]);
    const refused = await post(path, discard);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      revision: 1,
      kind: "promotion-discard-refused",
      epoch: 1,
      reason: "superseded",
    });
    expect((await post(path, { ...discard, epoch: 100 })).status).toBe(409);
    navigations.push(() => admission(1, "/projects/8/settings"));
    expect((await post("/__karst/ui/navigate", intent(1, "/projects/8/settings"))).status).toBe(
      200,
    );
    // Even a real ordinary navigation is not an issued promotion and cannot be discarded.
    expect((await post(path, discard)).status).toBe(409);
    expect(
      (
        await post("/__karst/ui/route-receipt", {
          revision: 1,
          kind: "route-receipt",
          epoch: 1,
          releaseImageId: IMAGE,
          deliveries: [],
          url: { pathname: "/projects/8/settings", search: "" },
        })
      ).status,
    ).toBe(200);
    expect(calls.filter((call) => call.kind === "discard-promotion")).toEqual([]);

    const seen: Request[] = [];
    let reply: unknown = { revision: 1, kind: "promotion-discarded", epoch: 1 };
    const authority = createLocalProcessProjectBrowserApplicationAuthority({
      fetch: async (input, init) => {
        seen.push(new Request(input, init));
        return Response.json(reply);
      },
    });
    const value = fixture(0);
    const request = {
      revision: 1 as const,
      kind: "discard-promotion" as const,
      mountId: MOUNT,
      epoch: 1,
    };
    await expect(authority.uiDelivery!.discardPromotion(value.record, request)).resolves.toEqual(
      reply,
    );
    expect(seen[0]!.url).toBe("http://127.0.0.1:4100/__karst/ui-delivery/discard-promotion");
    expect(seen[0]!.headers.get("authorization")).toBe(`Bearer ${"1".repeat(32)}`);
    expect(await seen[0]!.json()).toEqual(request);
    reply = { revision: 1, kind: "promotion-discarded", epoch: 2 };
    await expect(authority.uiDelivery!.discardPromotion(value.record, request)).rejects.toThrow(
      /epoch/u,
    );
    reply = { revision: 1, kind: "promotion-discarded", epoch: 1, extra: true };
    await expect(authority.uiDelivery!.discardPromotion(value.record, request)).rejects.toThrow();
  });

  it("discards a refused promotion before any level and fences late admission while newer navigation proceeds", async () => {
    const cleanup = pendingReply();
    const admissionReady = pendingReply();
    const { live, calls, navigations, post, clientId, promotionIntent, promotionAdmission } =
      await mounted({
        promotion: true,
        discardPromotion: async (_record, request) => {
          await cleanup.promise;
          return { revision: 1, kind: "promotion-discarded", epoch: request.epoch };
        },
      });
    navigations.push(async () => {
      await admissionReady.promise;
      return promotionAdmission(1);
    });
    const oldAdmission = post("/__karst/ui/navigate", promotionIntent(1));
    await vi.waitFor(() => expect(calls.some((call) => call.kind === "navigate")).toBe(true));
    const discarded = post("/__karst/ui/discard-promotion", {
      revision: 1,
      kind: "discard-promotion",
      epoch: 1,
    });
    await vi.waitFor(() =>
      expect(calls.find((call) => call.kind === "discard-promotion")?.request).toEqual({
        revision: 1,
        kind: "discard-promotion",
        mountId: MOUNT,
        epoch: 1,
      }),
    );
    admissionReady.resolve();
    expect(
      (
        await post("/__karst/ui/frames", {
          revision: 1,
          kind: "navigation",
          epoch: 1,
          routeId: "tasks",
        })
      ).status,
    ).toBe(409);
    expect((await post("/__karst/ui/navigate", intent(1, "/projects/7/tasks"))).status).toBe(409);
    expect(calls.filter((call) => call.kind === "issue")).toHaveLength(0);

    // A still serves operations while B is discarded, even though the feed's active release is B.
    const operation = await live.gateway.handle(
      clientRequest("/_server/query-refresh", clientId, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          ...releaseHeaders(releaseOf(fixture(0, true, { serverOwnedUiPlan: PLAN }))),
        },
        body: "[]",
      }),
    );
    expect(operation.status).toBe(200);
    expect(live.forwarded.at(-1)?.record.browserRelease.versionId).toBe(`b3:${hex("1")}`);
    // Cleanup of the old epoch may finish after a newer promotion is admitted, preserving its commit.
    navigations.push(() => promotionAdmission(2));
    expect((await post("/__karst/ui/navigate", promotionIntent(2))).status).toBe(200);
    const receipt = {
      revision: 1,
      kind: "route-receipt",
      epoch: 2,
      releaseImageId: promotionAdmission(2).releaseImageId,
      deliveries: [],
      url: { pathname: "/projects/7/tasks", search: "" },
    };
    cleanup.resolve();
    expect(await (await oldAdmission).json()).toEqual({
      revision: 1,
      kind: "navigation-refused",
      epoch: 1,
      reason: "superseded",
    });
    const answer = await discarded;
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ revision: 1, kind: "promotion-discarded", epoch: 1 });
    expect(answer.headers.get("set-cookie")).toBeNull();
    const confirmed = await post("/__karst/ui/route-receipt", receipt);
    expect(confirmed.status).toBe(200);
    expect(confirmed.headers.get(PROJECT_BROWSER_VERSION_HEADER)).toBe(
      promotionAdmission(2).versionId,
    );
    expect(calls.filter((call) => ["recover", "retire", "handoff"].includes(call.kind))).toEqual(
      [],
    );
    expect(live.events.filter((event) => event.kind === "browser-diagnostic")).toEqual([]);
  });

  it("reloads a promotion whose handoff was built against another publication; the host is not asked", async () => {
    const { calls, post, promotionIntent } = await mounted({
      promotion: true,
      handoffPrevious: `b3:${hex("e")}`,
    });
    const before = calls.length;
    const frames = { revision: 1, kind: "promotion", cursor: promotionIntent(1).promotion };
    const refused = await post("/__karst/ui/frames", frames);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      revision: 1,
      kind: "reload-required",
      reason: "successor-is-not-frame-compatible",
    });
    const navigation = await post("/__karst/ui/navigate", promotionIntent(1));
    expect(navigation.status).toBe(409);
    expect(await navigation.json()).toMatchObject({ kind: "navigation-refused", epoch: 1 });
    expect(calls.slice(before)).toEqual([]);
  });

  it("answers a host refusal of a proof-carrying request with the exact reload; a transport failure stays 503", async () => {
    let failure: Error = new ProjectHostControlRefusedError("/__karst/ui-delivery/issue", 400);
    const { navigations, post, promotionIntent } = await mounted({
      promotion: true,
      issue: async () => {
        throw failure;
      },
    });
    const frames = { revision: 1, kind: "promotion", cursor: promotionIntent(1).promotion };
    const refused = await post("/__karst/ui/frames", frames);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      revision: 1,
      kind: "reload-required",
      reason: "host-refused-issue",
    });
    failure = new Error("host connection reset");
    const unavailable = await post("/__karst/ui/frames", frames);
    expect(unavailable.status).toBe(503);
    expect(await unavailable.text()).toBe("project-ui-delivery-unavailable");

    navigations.push(() => {
      throw new ProjectHostControlRefusedError("/__karst/ui-delivery/navigate", 400);
    });
    const levelled = await post("/__karst/ui/navigate", promotionIntent(1));
    expect(levelled.status).toBe(409);
    expect(await levelled.json()).toEqual({
      revision: 1,
      kind: "navigation-refused",
      epoch: 1,
      reason: "unsupported",
    });
    navigations.push(() => {
      throw new Error("host connection reset");
    });
    expect((await post("/__karst/ui/navigate", promotionIntent(2))).status).toBe(503);

    // The local-process authority classifies the host's answer: only a 4xx is a refusal.
    let status = 400;
    const authority = createLocalProcessProjectBrowserApplicationAuthority({
      fetch: async () => new Response("{}", { status }),
    });
    const request = {
      revision: 1 as const,
      kind: "issue" as const,
      mountId: MOUNT,
      trigger: { kind: "query-change" as const },
    };
    await expect(authority.uiDelivery!.issue(fixture(0).record, request)).rejects.toBeInstanceOf(
      ProjectHostControlRefusedError,
    );
    status = 503;
    const transient = await authority
      .uiDelivery!.issue(fixture(0).record, request)
      .catch((error: unknown) => error);
    expect(transient).toBeInstanceOf(Error);
    expect(transient).not.toBeInstanceOf(ProjectHostControlRefusedError);
  });

  it("keeps the newer pending promotion discardable when an older intent arrives late", async () => {
    const ready = pendingReply();
    const { calls, navigations, post, promotionIntent, promotionAdmission } = await mounted({
      promotion: true,
    });
    navigations.push(async () => {
      await ready.promise;
      return promotionAdmission(3);
    });
    const pending = post("/__karst/ui/navigate", promotionIntent(3));
    await vi.waitFor(() =>
      expect(calls.filter((call) => call.kind === "navigate")).toHaveLength(1),
    );
    navigations.push(() => ({
      revision: 1,
      kind: "navigation-refused",
      epoch: 2,
      reason: "superseded",
    }));
    expect((await post("/__karst/ui/navigate", promotionIntent(2))).status).toBe(409);
    expect(
      (
        await post("/__karst/ui/discard-promotion", {
          revision: 1,
          kind: "discard-promotion",
          epoch: 3,
        })
      ).status,
    ).toBe(200);
    ready.resolve();
    expect(await (await pending).json()).toEqual({
      revision: 1,
      kind: "navigation-refused",
      epoch: 3,
      reason: "superseded",
    });
    expect(
      calls.filter((call) => call.kind === "discard-promotion").map((call) => call.request),
    ).toEqual([
      { revision: 1, kind: "discard-promotion", epoch: 3, mountId: MOUNT },
      { revision: 1, kind: "discard-promotion", epoch: 3, mountId: MOUNT },
    ]);
    navigations.push(() => ({
      revision: 1,
      kind: "navigation-refused",
      epoch: 4,
      reason: "unsupported",
    }));
    expect((await post("/__karst/ui/navigate", promotionIntent(4))).status).toBe(409);
    expect(
      (
        await post("/__karst/ui/discard-promotion", {
          revision: 1,
          kind: "discard-promotion",
          epoch: 4,
        })
      ).status,
    ).toBe(409);
    expect(calls.filter((call) => call.kind === "discard-promotion")).toHaveLength(2);
  });

  it("discard revokes in-flight issue, settlement and receipt answers without creating a terminal failure", async () => {
    const issuing = pendingReply();
    const settling = pendingReply();
    const receiving = pendingReply();
    let issues = 0;
    const { calls, opens, navigations, post, promotionIntent, promotionAdmission } = await mounted({
      promotion: true,
      issue: async () => {
        const id = deliveryId(++issues);
        if (issues === 2) await issuing.promise;
        return {
          revision: 1,
          kind: "issued",
          deliveryId: id,
          releaseImageId: `b3:${hex("d")}` as ReleaseImageId,
        };
      },
      settle: async (_record, request) => {
        if (request.outcome === "complete") {
          await settling.promise;
          return { revision: 1, kind: "terminal", reason: "host-settlement-mismatch" };
        }
        return { revision: 1, kind: "settled", outcome: request.outcome };
      },
      routeReceipt: async (_record, request) => {
        await receiving.promise;
        return {
          revision: 1,
          kind: "route-confirmed",
          epoch: request.receipt.epoch,
          route: {
            url: request.receipt.url,
            releaseImageId: `b3:${hex("d")}` as ReleaseImageId,
            versionId: `b3:${hex("1")}`,
          },
        };
      },
    });
    navigations.push(() => promotionAdmission(1));
    expect((await post("/__karst/ui/navigate", promotionIntent(1))).status).toBe(200);
    const frames = { revision: 1, kind: "navigation", epoch: 1, routeId: "settings" };
    const level = await post("/__karst/ui/frames", frames);
    const lateIssue = post("/__karst/ui/frames", frames);
    const lateSettle = post("/__karst/ui/settle", {
      revision: 1,
      kind: "settle",
      deliveryId: deliveryId(1),
      outcome: "complete",
    });
    const receipt = {
      revision: 1,
      kind: "route-receipt",
      epoch: 1,
      releaseImageId: `b3:${hex("d")}` as ReleaseImageId,
      deliveries: [],
      url: { pathname: "/projects/8/settings", search: "" },
    };
    const lateReceipt = post("/__karst/ui/route-receipt", receipt);
    await vi.waitFor(() => {
      expect(calls.filter((call) => call.kind === "issue")).toHaveLength(2);
      expect(calls.some((call) => call.kind === "settle")).toBe(true);
      expect(calls.some((call) => call.kind === "route-receipt")).toBe(true);
    });
    expect(
      (
        await post("/__karst/ui/discard-promotion", {
          revision: 1,
          kind: "discard-promotion",
          epoch: 1,
        })
      ).status,
    ).toBe(200);
    expect(opens.get(deliveryId(1))!.signal.aborted).toBe(true);
    await expect(level.body!.getReader().read()).rejects.toThrow();
    issuing.resolve();
    settling.resolve();
    receiving.resolve();
    expect((await lateIssue).status).toBe(409);
    expect(await (await lateSettle).json()).toEqual({
      revision: 1,
      kind: "superseded",
      deliveryId: deliveryId(1),
    });
    expect(await (await lateReceipt).json()).toEqual({
      revision: 1,
      kind: "route-receipt-refused",
      epoch: 1,
      reason: "superseded",
    });
    expect(calls.filter((call) => call.kind === "open")).toHaveLength(1);
    expect(calls.filter((call) => call.kind === "settle").at(-1)?.request).toEqual({
      revision: 1,
      kind: "settle",
      deliveryId: deliveryId(2),
      outcome: "superseded",
    });
    expect((await post("/__karst/ui/route-receipt", receipt)).status).toBe(409);
    expect(calls.filter((call) => call.kind === "route-receipt")).toHaveLength(1);
    expect(
      (await post("/__karst/ui/recover", { revision: 1, kind: "recover", epoch: 1 })).status,
    ).toBe(409);
    expect(calls.filter((call) => call.kind === "recover")).toHaveLength(0);
    navigations.push(() => admission(2, "/projects/7/tasks"));
    expect((await post("/__karst/ui/navigate", intent(2, "/projects/7/tasks"))).status).toBe(200);
  });

  it("exact recovery is bound to the host-selected URL: a document elsewhere is ordinary and leaves the reservation", async () => {
    const reserved = (request: { attemptId: string }) => ({
      revision: 1 as const,
      kind: "reserved" as const,
      attemptId: request.attemptId as never,
      releaseImageId: IMAGE,
      url: { pathname: "/projects/7/tasks", search: "" },
    });
    for (const claimAt of ["/projects/8/settings", "/projects/7/tasks"]) {
      const { live, calls, navigations, post } = await mounted({
        recover: async (_record, request) => reserved(request),
      });
      navigations.push(() => admission(1, "/projects/8/settings"));
      await post("/__karst/ui/navigate", intent(1, "/projects/8/settings"));
      expect(
        (
          await post("/__karst/ui/frames", {
            revision: 1,
            kind: "navigation",
            epoch: 1,
            routeId: "settings",
          })
        ).status,
      ).toBe(200);
      // The level failed after application; the host kept the last confirmed completed route.
      const terminal = await post("/__karst/ui/settle", {
        revision: 1,
        kind: "settle",
        deliveryId: deliveryId(1),
        outcome: "terminal",
      });
      expect(terminal.status).toBe(200);
      const recovered = await post("/__karst/ui/recover", {
        revision: 1,
        kind: "recover",
        deliveryId: deliveryId(1),
      });
      expect(recovered.status).toBe(200);
      const answer = (await recovered.json()) as { reloadTargetId: string; url: unknown };
      expect(answer).toMatchObject({
        kind: "reload-target-reserved",
        deliveryId: deliveryId(1),
        url: { pathname: "/projects/7/tasks", search: "" },
      });
      expect(calls.find((call) => call.kind === "recover")?.request).toMatchObject({
        kind: "recover",
        mountId: MOUNT,
        deliveryId: deliveryId(1),
        attemptId: answer.reloadTargetId,
      });
      const cookie = `host-reload-3000=${answer.reloadTargetId}`;
      expect(recovered.headers.get("set-cookie")).toContain(cookie);
      const opens = () => live.calls.filter((call) => call.kind === "open");
      if (claimAt !== "/projects/7/tasks") {
        // The origin-wide cookie reached a document elsewhere (another tab, another Back): it is
        // an ordinary document on the active release, never the reserved image, and the
        // recovering tab's reservation stays claimable.
        const elsewhere = await documentAt(live, claimAt, cookie);
        expect(elsewhere.status).toBe(200);
        expect(elsewhere.headers.get("set-cookie")).toBeNull();
        expect(opens().at(-1)?.request).not.toMatchObject({ attemptId: answer.reloadTargetId });
        expect(opens().at(-1)?.request).not.toMatchObject({ reserved: true });
      }
      // The bound URL claims the reservation: the host opens the reserved exact image.
      const document = await documentAt(live, "/projects/7/tasks", cookie);
      expect(document.status).toBe(200);
      expect(opens().at(-1)?.request).toMatchObject({
        attemptId: answer.reloadTargetId,
        reserved: true,
      });
    }
  });

  it("recovers the exact current epoch without an issued level, using only the host's confirmed target", async () => {
    const url = { pathname: "/projects/7/settings", search: "" };
    const { live, calls, navigations, post } = await mounted({
      recover: async (_record, request) => ({
        revision: 1,
        kind: "reserved",
        attemptId: request.attemptId,
        releaseImageId: IMAGE,
        url,
      }),
    });
    const recover = { revision: 1, kind: "recover", epoch: 2 };
    expect((await post("/__karst/ui/recover", recover)).status).toBe(409); // no accepted epoch
    navigations.push(() => admission(2, "/projects/8/tasks"));
    expect((await post("/__karst/ui/navigate", intent(2, "/projects/8/tasks"))).status).toBe(200);
    for (const invalid of [
      { ...recover, epoch: 0 },
      { ...recover, epoch: "2" },
      { ...recover, deliveryId: deliveryId(1) },
      { ...recover, url },
      { ...recover, releaseImageId: IMAGE },
    ]) {
      expect((await post("/__karst/ui/recover", invalid)).status).toBe(400);
    }
    for (const epoch of [1, 3])
      expect((await post("/__karst/ui/recover", { ...recover, epoch })).status).toBe(409);
    expect(calls.some((call) => call.kind === "recover")).toBe(false);
    const recovered = await post("/__karst/ui/recover", recover);
    expect(recovered.status).toBe(200);
    const answer = (await recovered.json()) as { reloadTargetId: string };
    expect(answer).toMatchObject({ kind: "reload-target-reserved", epoch: 2, url });
    expect(answer).not.toHaveProperty("deliveryId");
    expect(calls.filter((call) => call.kind === "recover")).toEqual([
      {
        kind: "recover",
        request: {
          ...recover,
          mountId: MOUNT,
          attemptId: answer.reloadTargetId,
        },
      },
    ]);
    expect(calls.some((call) => ["issue", "settle"].includes(call.kind))).toBe(false);
    expect((await post("/__karst/ui/recover", recover)).status).toBe(409);
    expect((await post("/__karst/ui/navigate", intent(3, "/projects/8/tasks"))).status).toBe(409);
    const cookie = `host-reload-3000=${answer.reloadTargetId}`;
    expect(recovered.headers.get("set-cookie")).toContain(cookie);
    expect((await documentAt(live, url.pathname, cookie)).status).toBe(200);
    expect(live.calls.filter((call) => call.kind === "open").at(-1)?.request).toMatchObject({
      attemptId: answer.reloadTargetId,
      reserved: true,
    });
  });

  it("refuses a server call during a UI release switch as KST_IMAGE_TRANSITION_PENDING before acceptance (BUGS #1365)", async () => {
    const { live, navigations, post, clientId } = await mounted({
      recover: async (_record, request) => ({
        revision: 1,
        kind: "reserved",
        attemptId: request.attemptId,
        releaseImageId: IMAGE,
        url: { pathname: "/projects/7/settings", search: "" },
      }),
    });
    navigations.push(() => admission(2, "/projects/8/tasks"));
    expect((await post("/__karst/ui/navigate", intent(2, "/projects/8/tasks"))).status).toBe(200);
    expect(
      (await post("/__karst/ui/recover", { revision: 1, kind: "recover", epoch: 2 })).status,
    ).toBe(200);
    const forwarded = live.forwarded.length;
    const call = await serverCall(live, clientId);
    // A coded pre-accept refusal, not a bare 409 the page reads as an unknown outcome.
    expect(call.status).toBe(409);
    expect(call.headers.get("x-server-function-error")).toBe("true");
    expect(await call.json()).toMatchObject({
      ok: false,
      code: "KST_IMAGE_TRANSITION_PENDING",
      repair: { id: "retry-after", params: { reason: "transition-pending" } },
    });
    expect(live.forwarded).toHaveLength(forwarded);
  });

  it("refuses a server call after a UI delivery failed after applying with the terminal not-run code", async () => {
    const { live, navigations, post, clientId } = await mounted();
    navigations.push(() => admission(1, "/projects/8/settings"));
    await post("/__karst/ui/navigate", intent(1, "/projects/8/settings"));
    expect(
      (
        await post("/__karst/ui/frames", {
          revision: 1,
          kind: "navigation",
          epoch: 1,
          routeId: "settings",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await post("/__karst/ui/settle", {
          revision: 1,
          kind: "settle",
          deliveryId: deliveryId(1),
          outcome: "terminal",
        })
      ).status,
    ).toBe(200);
    const forwarded = live.forwarded.length;
    const call = await serverCall(live, clientId);
    expect(call.status).toBe(409);
    expect(await call.json()).toMatchObject({
      ok: false,
      code: "KST_UI_DELIVERY_FAILED_AFTER_APPLY",
      repair: { id: "reload-exact-predecessor", params: { reason: "terminal-ui-delivery" } },
    });
    expect(live.forwarded).toHaveLength(forwarded);
  });

  /** A page's server call under the mounted release A. */
  const serverCall = (live: Awaited<ReturnType<typeof mounted>>["live"], clientId: string) =>
    live.gateway.handle(
      clientRequest("/_server/data/sha256%3Aecho", clientId, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          ...releaseHeaders(releaseOf(fixture(0, true, { serverOwnedUiPlan: PLAN }))),
          "content-type": "application/json",
          "x-server-function-format": "8",
        },
        body: "[]",
      }),
    );

  it("fences an epoch recovery while awaiting the host and releases its reservation if the mount retires", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let finishPrior!: () => void;
    const prior = new Promise<void>((resolve) => {
      finishPrior = resolve;
    });
    const { live, calls, navigations, post } = await mounted({
      recover: async (_record, request) => {
        await pending;
        return {
          revision: 1,
          kind: "reserved",
          attemptId: request.attemptId,
          releaseImageId: IMAGE,
          url: { pathname: "/projects/7/tasks", search: "" },
        };
      },
      routeReceipt: async (_record, request) => {
        await prior;
        return {
          revision: 1,
          kind: "route-confirmed",
          epoch: request.receipt.epoch,
          route: { url: request.receipt.url, releaseImageId: IMAGE, versionId: `b3:${hex("1")}` },
        };
      },
    });
    navigations.push(() => admission(1, "/projects/8/settings"));
    await post("/__karst/ui/navigate", intent(1, "/projects/8/settings"));
    navigations.push(async () => {
      await prior;
      return admission(2, "/projects/9/tasks");
    });
    const lateAdmission = post("/__karst/ui/navigate", intent(2, "/projects/9/tasks"));
    const receipt = {
      revision: 1,
      kind: "route-receipt",
      epoch: 1,
      url: { pathname: "/projects/8/settings", search: "" },
      releaseImageId: IMAGE,
      deliveries: [],
    };
    const lateReceipt = post("/__karst/ui/route-receipt", receipt);
    await vi.waitFor(() => expect(calls.some((call) => call.kind === "route-receipt")).toBe(true));
    const recovery = { revision: 1, kind: "recover", epoch: 1 };
    const recovering = post("/__karst/ui/recover", recovery);
    await vi.waitFor(() => expect(calls.some((call) => call.kind === "recover")).toBe(true));
    finishPrior();
    expect((await lateAdmission).status).toBe(409);
    expect((await lateReceipt).status).toBe(409);
    expect((await post("/__karst/ui/recover", recovery)).status).toBe(409);
    expect((await post("/__karst/ui/navigate", intent(2, "/projects/9/tasks"))).status).toBe(409);
    expect(
      (
        await post("/__karst/ui/frames", {
          revision: 1,
          kind: "navigation",
          epoch: 1,
          routeId: "settings",
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await post("/__karst/ui/route-receipt", {
          revision: 1,
          kind: "route-receipt",
          epoch: 1,
          url: { pathname: "/projects/8/settings", search: "" },
          releaseImageId: IMAGE,
          deliveries: [],
        })
      ).status,
    ).toBe(409);
    expect((await post("/__karst/ui/retire", { revision: 1, kind: "retire" })).status).toBe(200);
    finish();
    const refused = await recovering;
    expect(refused.status).toBe(409);
    expect(refusalOf(await refused.json())).toMatchObject({
      code: "KST_RELOAD_TARGET_UNAVAILABLE",
      params: { reason: "selection-moved" },
    });
    expect(refused.headers.get("set-cookie")).toBeNull();
    expect(live.calls.filter((call) => call.kind === "settle").at(-1)?.request).toMatchObject({
      outcome: "released",
    });
  });

  it("a level that completed before its transition failed still recovers: the receipt was refused or unanswered", async () => {
    const reserved = (request: { attemptId: string }) => ({
      revision: 1 as const,
      kind: "reserved" as const,
      attemptId: request.attemptId as never,
      releaseImageId: IMAGE,
      url: { pathname: "/projects/7/tasks", search: "" },
    });
    const { calls, navigations, opens, post } = await mounted({
      recover: async (_record, request) => reserved(request),
    });
    navigations.push(() => admission(1, "/projects/8/settings"));
    await post("/__karst/ui/navigate", intent(1, "/projects/8/settings"));
    expect(
      (
        await post("/__karst/ui/frames", {
          revision: 1,
          kind: "navigation",
          epoch: 1,
          routeId: "settings",
        })
      ).status,
    ).toBe(200);
    opens.get(deliveryId(1))!.end();
    const settle = (outcome: string) =>
      post("/__karst/ui/settle", {
        revision: 1,
        kind: "settle",
        deliveryId: deliveryId(1),
        outcome,
      });
    expect((await settle("complete")).status).toBe(200);
    // The browser fails the transition on its completed level: the settle is a mismatch, and
    // recovery still reserves the host's confirmed route rather than leaving the document halted.
    expect(await (await settle("terminal")).json()).toMatchObject({
      kind: "terminal",
      reason: "host-settlement-mismatch",
    });
    const recovered = await post("/__karst/ui/recover", {
      revision: 1,
      kind: "recover",
      deliveryId: deliveryId(1),
    });
    expect(recovered.status).toBe(200);
    expect(await recovered.json()).toMatchObject({
      kind: "reload-target-reserved",
      deliveryId: deliveryId(1),
      url: { pathname: "/projects/7/tasks", search: "" },
    });
    expect(calls.filter((call) => call.kind === "recover")).toHaveLength(1);
    // One recovery per document.
    expect(
      (
        await post("/__karst/ui/recover", {
          revision: 1,
          kind: "recover",
          deliveryId: deliveryId(1),
        })
      ).status,
    ).toBe(409);
  });

  it("a completed level keeps its release only while that release is among the newest four", () => {
    const state: Parameters<typeof rememberLevelOutcome<{ readonly index: number }>>[0] = {};
    const releases = Array.from({ length: 6 }, (_, index) => ({ index }));
    for (const [index, release] of releases.entries()) {
      rememberLevelOutcome(state, `first-${index}`, "complete", release);
      rememberLevelOutcome(state, `second-${index}`, "complete", release);
      rememberLevelOutcome(state, `failed-${index}`, "terminal", release);
    }
    const outcomes = state.uiLevelOutcomes!;
    // Every outcome stays remembered, so a late settle is still idempotent.
    expect(outcomes.size).toBe(18);
    for (const index of [0, 1]) {
      expect(outcomes.get(`first-${index}`)).toEqual({ outcome: "complete" });
      expect(outcomes.get(`second-${index}`)).toEqual({ outcome: "complete" });
    }
    for (const index of [2, 3, 4, 5]) {
      expect(outcomes.get(`first-${index}`)?.selected).toBe(releases[index]);
      expect(outcomes.get(`second-${index}`)?.selected).toBe(releases[index]);
    }
    // Only a completed level is recovered by its release.
    expect(outcomes.get("failed-5")).toEqual({ outcome: "terminal" });
  });

  it("a promotion handoff reserves the host-selected image at the newest URL and closes the mount's streams", async () => {
    const { live, calls, opens, navigations, post } = await mounted({
      handoff: async (_record, request) => ({
        revision: 1,
        kind: "reserved",
        attemptId: request.attemptId,
        releaseImageId: IMAGE,
        url: request.url,
      }),
    });
    navigations.push(() => admission(1, "/projects/7/tasks"));
    await post("/__karst/ui/navigate", intent(1, "/projects/7/tasks"));
    const level = await post("/__karst/ui/frames", {
      revision: 1,
      kind: "navigation",
      epoch: 1,
      routeId: "tasks",
    });
    expect(level.status).toBe(200);
    expect(
      (
        await post("/__karst/ui/recover", {
          revision: 1,
          kind: "handoff",
          url: { pathname: "/projects/8/tasks#x", search: "" },
        })
      ).status,
    ).toBe(400);
    // The fixture host renders `/projects/7/tasks`: the newest destination here is that URL again.
    const handoff = await post("/__karst/ui/recover", {
      revision: 1,
      kind: "handoff",
      url: { pathname: "/projects/7/tasks", search: "" },
    });
    expect(handoff.status).toBe(200);
    const answer = (await handoff.json()) as { reloadTargetId: string };
    expect(answer).toMatchObject({
      kind: "reload-target-reserved",
      url: { pathname: "/projects/7/tasks", search: "" },
    });
    expect(calls.find((call) => call.kind === "handoff")?.request).toEqual({
      revision: 1,
      kind: "handoff",
      mountId: MOUNT,
      attemptId: answer.reloadTargetId,
      url: { pathname: "/projects/7/tasks", search: "" },
    });
    // Every stream of the mount ends without waiting; the document takes no further delivery.
    expect(opens.get(deliveryId(1))!.signal.aborted).toBe(true);
    expect((await post("/__karst/ui/navigate", intent(2, "/projects/7/settings"))).status).toBe(
      409,
    );
    expect(
      (
        await post("/__karst/ui/recover", {
          revision: 1,
          kind: "handoff",
          url: { pathname: "/", search: "" },
        })
      ).status,
    ).toBe(409);
    const document = await documentAt(
      live,
      "/projects/7/tasks",
      `host-reload-3000=${answer.reloadTargetId}`,
    );
    expect(document.status).toBe(200);
    expect(live.calls.filter((call) => call.kind === "open").at(-1)?.request).toMatchObject({
      attemptId: answer.reloadTargetId,
    });
  });
});

// The `/__karst/program/*` route group and the `program` events.
describe("project browser gateway program routes", () => {
  function tuple(args: readonly unknown[]) {
    const encoded = encodeTransportTuple(args);
    if (!encoded.ok) throw new Error(encoded.failure.reason);
    return encoded.encoded;
  }
  function result(value: unknown) {
    const encoded = encodeOperationResult(value);
    if (!encoded.ok) throw new Error(encoded.failure.reason);
    return encoded.encoded;
  }
  const REVISION = `mpr1_b3:${"c".repeat(32)}`;
  /** A stub successor message the gateway splices into an answer as issued. */
  const message = (tag: string) => enc.encode(JSON.stringify({ abi: "nf-successor/6", tag }));
  const spliced = (tag: string) => ({ abi: "nf-successor/6", tag });
  const PROGRAM_PENDING = Object.freeze({
    code: "KST_PROGRAM_ACTIVATION_NOT_READY",
    fault: "system" as const,
    message: "pending",
    repair: Object.freeze({
      id: "retry-after",
      params: Object.freeze({
        reason: "compatibility-pending",
        programId: "notes",
        acceptedRevisionId: null,
        acceptedRecordId: null,
      }),
    }),
  });

  function fakeProgramPort() {
    const opens: ProgramActivationOpenRequest[] = [];
    const calls: ProgramActivationCallRequest[] = [];
    const releases: Array<{ browserClientId: string; activationIds: readonly string[] }> = [];
    const releasedClients: string[] = [];
    const statusCalls: Array<readonly string[]> = [];
    const rebindCalls: ProgramActivationRebindRequest[] = [];
    let rebindResult: ProgramActivationRebindResult = { ok: true };
    const updateCalls: ProgramActivationUpdateRequest[] = [];
    const updatedCalls: ProgramActivationUpdatedRequest[] = [];
    let updateResult: ProgramActivationUpdateResult = {
      ok: true,
      revisionId: REVISION,
      successor: message("update"),
      styleCandidates: [],
    };
    let updatedResult: ProgramActivationUpdatedResult = { ok: true };
    const streamCalls: ProgramActivationStreamRequest[] = [];
    let streamResult: ProgramActivationStreamResult = { ok: true, kind: "idle" };
    const events = createAuthoringEvents(() => undefined);
    let openResult: ProgramActivationOpenResult = {
      ok: true,
      activationId: "mca1_one",
      revisionId: REVISION,
      successor: message("open"),
      styleCandidates: [],
    };
    const port: ProgramActivationOwnerV1 = {
      observationBasis: () => undefined,
      async open(request) {
        opens.push(request);
        return openResult;
      },
      async call(request) {
        calls.push(request);
        if (request.entryId === "server:unit") return { ok: true };
        if (request.entryId === "server:native")
          return {
            ok: true,
            value: (request.args[0] as URLSearchParams | FormData).getAll("name"),
          };
        return request.entryId === "server:fail"
          ? {
              ok: false,
              error: {
                origin: "refusal",
                name: "ProgramDispatchRefusal",
                message: "retired",
                code: "KST_PROGRAM_DISPATCH_REFUSED",
                fault: "system",
                reason: "retired-activation",
              },
            }
          : { ok: true, value: { echoed: request.args } };
      },
      async release(request) {
        releases.push(request);
      },
      async releaseClient(browserClientId) {
        releasedClients.push(browserClientId);
      },
      async status(programIds) {
        statusCalls.push(programIds);
        const eligible: ProgramStatus = {
          programId: "notes",
          head: REVISION,
          selector: null,
          eligibility: "eligible",
          compatibility: null,
          suspension: null,
          diagnostics: [],
        } as unknown as ProgramStatus;
        // An ended program answers a terminal row; a missing one none.
        const ended: ProgramEndedStatus = {
          programId: "gone",
          eligibility: "ended",
          head: null,
          diagnostics: [ENDED_DIAGNOSTIC],
        };
        return [eligible, ended];
      },
      async rebind(request) {
        rebindCalls.push(request);
        return rebindResult;
      },
      async update(request) {
        updateCalls.push(request);
        return updateResult;
      },
      async updated(request) {
        updatedCalls.push(request);
        return updatedResult;
      },
      async stream(request) {
        streamCalls.push(request);
        return streamResult;
      },
    };
    return {
      port,
      opens,
      calls,
      releases,
      releasedClients,
      statusCalls,
      rebindCalls,
      updateCalls,
      updatedCalls,
      streamCalls,
      answerStream(result: ProgramActivationStreamResult) {
        streamResult = result;
      },
      answerRebind(result: ProgramActivationRebindResult) {
        rebindResult = result;
      },
      answerUpdate(result: ProgramActivationUpdateResult) {
        updateResult = result;
      },
      answerUpdated(result: ProgramActivationUpdatedResult) {
        updatedResult = result;
      },
      refuseOpen(diagnostics: Extract<ProgramActivationOpenResult, { ok: false }>["diagnostics"]) {
        openResult = { ok: false, diagnostics };
      },
      answerOpen(result: ProgramActivationOpenResult) {
        openResult = result;
      },
      events,
      emit(programId: string, streamed = false) {
        events.post({
          kind: "program",
          event: streamed ? { programId, kind: "streamed" } : { programId },
        });
      },
    };
  }

  async function programHarness(
    bound = true,
    releases = 1,
    styles?: ProgramStyleServiceV1,
    auth?: Parameters<typeof createAuthoringGateway>[0]["auth"],
    more: Pick<
      NonNullable<Parameters<typeof harness>[7]>,
      "clock" | "clientGraceMs" | "helm" | "mintClientId"
    > = {},
  ) {
    const values = Array.from({ length: releases }, (_, seq) => fixture(seq));
    const value = values[0]!;
    const fake = fakeProgramPort();
    let port: ProgramActivationOwnerV1 | undefined = bound ? fake.port : undefined;
    const live = harness(values, ORIGIN, undefined, undefined, undefined, undefined, () => port, {
      ...(styles === undefined ? {} : { programStyles: () => styles }),
      ...(auth === undefined ? {} : { auth }),
      ...more,
      events: fake.events,
    });
    await live.served.reopen(value.request, { record: value.record });
    const browser = await bootstrap(live.gateway);
    const snapshot = (await (
      await live.gateway.handle(clientRequest("/__karst/project/snapshot", browser.browserClientId))
    ).json()) as { release: ProjectBrowserReleaseV1 };
    const post = (
      path: string,
      body: unknown,
      init: { clientId?: string; headers?: Record<string, string>; noHave?: true } = {},
    ) =>
      live.gateway.handle(
        clientRequest(path, init.clientId ?? browser.browserClientId, {
          method: "POST",
          // A page that runs no record of the program; a case names another record or drops the header.
          headers: {
            origin: ORIGIN,
            "content-type": "application/json",
            ...releaseHeaders(snapshot.release),
            ...(init.noHave === true ? {} : { [INTERPRETED_HAVE_HEADER_V1]: "none" }),
            ...init.headers,
          },
          body: JSON.stringify(body),
        }),
      );
    return {
      live,
      fake,
      browser,
      release: snapshot.release,
      post,
      values,
      bind(next: ProgramActivationOwnerV1 | undefined) {
        port = next;
      },
    };
  }

  it("answers 404 on every program route while the activation port is unbound", async () => {
    const { post, bind, fake, release } = await programHarness(false);
    // A well-formed request crosses and learns there is no program side; a malformed one is refused
    // before anything crosses.
    expect((await post("/__karst/program/open", {})).status).toBe(400);
    const activationId = "mca1_one";
    for (const [path, body] of [
      ["/__karst/program/open", { programId: "notes" }],
      ["/__karst/program/call", { activationId, entryId: "server:x", encodedArgs: tuple([]) }],
      ["/__karst/program/release", { activationIds: [activationId] }],
      ["/__karst/program/status", { programIds: ["notes"] }],
      ["/__karst/program/rebind", { activationId, successor: release }],
      ["/__karst/program/update", { activationId }],
      ["/__karst/program/updated", { activationId, revisionId: REVISION }],
      ["/__karst/program/stream", { activationId }],
    ] as const) {
      const response = await post(path, { revision: 1, ...body });
      expect([path, response.status, await response.text()]).toEqual([
        path,
        404,
        "project-program-unavailable",
      ]);
    }
    // Late binding: the same gateway serves the routes once the runtime binds the port.
    bind(fake.port);
    expect((await post("/__karst/program/open", { revision: 1, programId: "notes" })).status).toBe(
      200,
    );
  });

  it("delivers release-bound styles for program messages and epoch batch requests", async () => {
    const calls: Array<{
      release: ProjectBrowserReleaseV1;
      classes: readonly string[];
      epochId?: string;
    }> = [];
    const styles = {
      epochId: "sae1_b3:epoch",
      candidates: ["w-13"],
      classes: ["w-13"],
      entries: [],
      support: [],
    };
    const service: ProgramStyleServiceV1 = {
      async styles(release, classes, epochId) {
        calls.push({ release, classes, epochId });
        return { ok: true, styles };
      },
    };
    const { post, fake, release } = await programHarness(true, 1, service);
    fake.answerOpen({
      ok: true,
      activationId: "mca1_one",
      revisionId: REVISION,
      successor: message("open"),
      styleCandidates: ["w-13"],
    });
    fake.answerUpdate({
      ok: true,
      revisionId: REVISION,
      successor: message("update"),
      styleCandidates: ["w-13"],
    });
    const open = await post(PROGRAM_PATHS_V1.open, { revision: 1, programId: "notes" });
    expect(open.status).toBe(200);
    expect(await open.json()).toMatchObject({ kind: "opened", styles });
    const update = await post(PROGRAM_PATHS_V1.update, {
      revision: 1,
      activationId: "mca1_one",
    });
    expect(await update.json()).toMatchObject({ kind: "issued", styles });
    fake.answerStream({
      ok: true,
      kind: "streamed",
      streamId: "s1",
      seq: 1,
      revisionId: REVISION,
      successor: message("stream"),
      styleCandidates: ["w-13"],
    });
    const stream = await post(PROGRAM_PATHS_V1.stream, {
      revision: 1,
      activationId: "mca1_one",
    });
    expect(await stream.json()).toMatchObject({ kind: "streamed", styles });
    fake.answerStream({
      ok: true,
      kind: "ended",
      streamId: "s1",
      outcome: "abandoned",
      revisionId: REVISION,
      successor: message("ended"),
      styleCandidates: ["w-13"],
    });
    const ended = await post(PROGRAM_PATHS_V1.stream, {
      revision: 1,
      activationId: "mca1_one",
    });
    expect(await ended.json()).toMatchObject({ kind: "ended", styles });
    const batch = await post(PROGRAM_PATHS_V1.styles, {
      epochId: styles.epochId,
      classes: ["w-13"],
    });
    expect(batch.status).toBe(200);
    expect(await batch.json()).toEqual({ ok: true, styles });
    expect(calls).toHaveLength(5);
    expect(
      calls.every((call) => call.release.stylesheet.digest === release.stylesheet.digest),
    ).toBe(true);
    expect(calls[4]).toEqual({ release, classes: ["w-13"], epochId: styles.epochId });
    expect(
      (
        await post(PROGRAM_PATHS_V1.styles, {
          revision: 1,
          epochId: styles.epochId,
          classes: [],
        })
      ).status,
    ).toBe(400);
  });

  it("answers open, update and stream with the successor against the record the page names", async () => {
    const { post, fake } = await programHarness();
    const have = `b3:${"3".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
    const open = await post(PROGRAM_PATHS_V1.open, { revision: 1, programId: "notes" });
    expect(open.status).toBe(200);
    expect(await open.json()).toEqual({
      revision: 1,
      kind: "opened",
      activationId: "mca1_one",
      revisionId: REVISION,
      successor: spliced("open"),
    });
    expect(fake.opens.at(-1)).toMatchObject({ interpreted: { have: null } });
    const update = await post(
      PROGRAM_PATHS_V1.update,
      { revision: 1, activationId: "mca1_one" },
      { headers: { [INTERPRETED_HAVE_HEADER_V1]: have } },
    );
    expect(await update.json()).toEqual({
      revision: 1,
      kind: "issued",
      revisionId: REVISION,
      successor: spliced("update"),
    });
    expect(fake.updateCalls.at(-1)).toMatchObject({ interpreted: { have } });
    fake.answerStream({
      ok: true,
      kind: "streamed",
      streamId: "s1",
      seq: 2,
      revisionId: REVISION,
      successor: message("stream"),
      styleCandidates: [],
    });
    const stream = await post(
      PROGRAM_PATHS_V1.stream,
      { revision: 1, activationId: "mca1_one" },
      { headers: { [INTERPRETED_HAVE_HEADER_V1]: have } },
    );
    expect(await stream.json()).toMatchObject({
      kind: "streamed",
      streamId: "s1",
      seq: 2,
      successor: { tag: "stream" },
    });
    expect(fake.streamCalls.at(-1)).toMatchObject({ interpreted: { have } });
    // Every route that delivers code requires the header; a malformed one refuses; neither reaches the port.
    const asked = fake.updateCalls.length + fake.opens.length + fake.streamCalls.length;
    for (const [path, body] of [
      [PROGRAM_PATHS_V1.open, { revision: 1, programId: "notes" }],
      [PROGRAM_PATHS_V1.update, { revision: 1, activationId: "mca1_one" }],
      [PROGRAM_PATHS_V1.stream, { revision: 1, activationId: "mca1_one" }],
    ] as const) {
      const missing = await post(path, body, { noHave: true });
      expect([missing.status, await missing.text()]).toEqual([400, "project-program-invalid"]);
      expect(
        (await post(path, body, { headers: { [INTERPRETED_HAVE_HEADER_V1]: "b3:short" } })).status,
      ).toBe(400);
    }
    expect(fake.updateCalls.length + fake.opens.length + fake.streamCalls.length).toBe(asked);
  });

  it("opens a pinned revision only while the current selection for the release's base executes it", async () => {
    const { post, fake, values, bind } = await programHarness();
    // The gateway reads only the state the coordinator posts on the event port.
    const select = (state: AttachmentStateV1 | null) =>
      fake.events.post({ kind: "attachments", state });
    const record = values[0]!.record;
    const badge = rowBadge();
    const selected = (base: Partial<typeof ATTACHMENT_BASE>): AttachmentStateV1 => ({
      kind: "selection",
      selection: selectionAt(
        attachmentComposition([badge], true, { ...ATTACHMENT_BASE, ...base }),
        { hostIncarnation: "host-1" },
      ),
      settled: true,
    });
    const open = (revisionId: string) =>
      post("/__karst/program/open-revision", {
        revision: 1,
        programId: badge.programId,
        revisionId,
      });
    const refusedWith = async (response: Response) => {
      expect(response.status).toBe(409);
      return (
        (await response.json()) as { diagnostics: { code: string; repair: { id: string } }[] }
      ).diagnostics;
    };
    // No selection, a selection for another base, and a revision the selection does not execute.
    expect((await refusedWith(await open(badge.revisionId)))[0]).toMatchObject({
      code: "KST_ATTACHED_REVISION_NOT_EXECUTING",
      repair: { id: "refetch-attachment-selection" },
    });
    select(selected({}));
    expect((await refusedWith(await open(badge.revisionId)))[0]!.code).toBe(
      "KST_ATTACHED_REVISION_NOT_EXECUTING",
    );
    const current = selected({
      acceptedRevisionId: record.acceptedRevisionId,
      acceptedRecordId: record.acceptedRecordId,
    });
    select(current);
    expect((await refusedWith(await open(`mpr1_b3:${"e".repeat(32)}`)))[0]!.code).toBe(
      "KST_ATTACHED_REVISION_NOT_EXECUTING",
    );
    expect(fake.opens).toEqual([]);
    const opened = await open(badge.revisionId);
    expect(opened.status).toBe(200);
    expect(fake.opens).toEqual([
      expect.objectContaining({ programId: badge.programId, revisionId: badge.revisionId }),
    ]);
    // The selection moves while the owner opens: the activation is released, never handed out.
    bind({
      ...fake.port,
      async open(request) {
        select(null);
        return fake.port.open(request);
      },
    });
    expect((await refusedWith(await open(badge.revisionId)))[0]!.code).toBe(
      "KST_ATTACHED_REVISION_NOT_EXECUTING",
    );
    expect(fake.releases).toEqual([expect.objectContaining({ activationIds: ["mca1_one"] })]);
    bind(fake.port);
    select(current);
    expect(
      (
        await post("/__karst/program/open-revision", {
          revision: 1,
          programId: badge.programId,
          revisionId: "head",
        })
      ).status,
    ).toBe(400);
  });

  it("refuses a foreign origin, an unknown client and a release this client was not issued", async () => {
    const { post, fake, release } = await programHarness();
    const open = { revision: 1, programId: "notes" };
    expect(
      (await post("/__karst/program/open", open, { headers: { origin: "http://evil.test" } }))
        .status,
    ).toBe(403);
    const unknown = await post("/__karst/program/open", open, {
      clientId: `pbc1_${"9".repeat(32)}`,
    });
    expect(unknown.status).toBe(403);
    expect(await unknown.text()).toBe("project-client-refused");
    const foreign = await post("/__karst/program/open", open, {
      headers: {
        [PROJECT_BROWSER_VERSION_HEADER]: `b3:${"f".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      },
    });
    expect(foreign.status).toBe(409);
    expect(await foreign.text()).toBe("project-release-refused");
    const stylesheet = await post(
      "/__karst/program/status",
      { revision: 1, programIds: ["notes"] },
      {
        headers: { [PROJECT_BROWSER_STYLESHEET_HEADER]: release.revision.digest },
      },
    );
    expect(stylesheet.status).toBe(409);
    expect((await post("/__karst/program/open", "not an open request")).status).toBe(400);
    expect(fake.opens).toEqual([]);
    expect(fake.statusCalls).toEqual([]);
  });

  it("admits call, status and release from a page held on an older issued release; open stays exact", async () => {
    const { live, post, fake, values, browser } = await programHarness(true, 6);
    // Five later promotions move the held release out of the gateway's recent window; this client
    // was never issued them.
    for (const later of values.slice(1))
      await live.served.reopen(later.request, { record: later.record });
    const open = await post("/__karst/program/open", { revision: 1, programId: "notes" });
    expect(open.status).toBe(409);
    expect(await open.text()).toBe("project-release-refused");
    const called = await post("/__karst/program/call", {
      revision: 1,
      activationId: "mca1_one",
      entryId: "server:save",
      encodedArgs: tuple([]),
    });
    expect(called.status).toBe(200);
    const status = await post("/__karst/program/status", { revision: 1, programIds: ["notes"] });
    expect(status.status).toBe(200);
    // Release names no release at all: the owner checks the activations belong to this client.
    const released = await post(
      "/__karst/program/release",
      { revision: 1, activationIds: ["mca1_one"] },
      {
        headers: {
          [PROJECT_BROWSER_VERSION_HEADER]: `b3:${"f".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        },
      },
    );
    expect(released.status).toBe(200);
    expect(released.headers.get(PROJECT_BROWSER_VERSION_HEADER)).toBeNull();
    expect(fake.opens).toEqual([]);
    expect(fake.calls.map((call) => call.browserClientId)).toEqual([browser.browserClientId]);
    expect(fake.releases).toEqual([
      { browserClientId: browser.browserClientId, activationIds: ["mca1_one"] },
    ]);
    // A release this client was never issued is still refused for a call.
    const foreign = await post(
      "/__karst/program/call",
      { revision: 1, activationId: "mca1_one", entryId: "server:save", encodedArgs: tuple([]) },
      { headers: { [PROJECT_BROWSER_VERSION_HEADER]: values[5]!.record.browserRelease.versionId } },
    );
    expect(foreign.status).toBe(409);
  });

  it("releases an activation the port issued when its answer cannot be sent", async () => {
    const { post, fake, browser } = await programHarness();
    fake.answerOpen({
      ok: true,
      activationId: "mca1_lost",
      revisionId: REVISION,
      successor: new Uint8Array(),
      styleCandidates: [],
    });
    const response = await post("/__karst/program/open", { revision: 1, programId: "notes" });
    expect(response.status).toBe(503);
    expect(fake.releases).toEqual([
      { browserClientId: browser.browserClientId, activationIds: ["mca1_lost"] },
    ]);
  });

  it("forwards open with the verified release and client, and splices the successor message as issued", async () => {
    const { post, fake, release, browser } = await programHarness();
    const response = await post("/__karst/program/open", {
      revision: 1,
      programId: "notes",
      waitMs: 250,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get(PROJECT_BROWSER_PUBLICATION_HEADER)).toBe(release.publicationRef);
    expect(await response.json()).toEqual({
      revision: 1,
      kind: "opened",
      activationId: "mca1_one",
      revisionId: REVISION,
      successor: spliced("open"),
    });
    expect(fake.opens).toEqual([
      {
        programId: "notes",
        release,
        browserClientId: browser.browserClientId,
        waitMs: 250,
        interpreted: { have: null },
      },
    ]);
    const pending = {
      code: "KST_PROGRAM_ACTIVATION_NOT_READY",
      fault: "system" as const,
      message: "pending",
      repair: {
        id: "retry-after",
        params: {
          reason: "compatibility-pending",
          programId: "notes",
          acceptedRevisionId: null,
          acceptedRecordId: null,
        },
      },
    };
    fake.refuseOpen([pending]);
    const refused = await post("/__karst/program/open", { revision: 1, programId: "notes" });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ revision: 1, kind: "refused", diagnostics: [pending] });
  });

  it("takes a program call's user from the gateway's assertion, and a fault runs no call", async () => {
    const reading: { fault: boolean } = { fault: false };
    const { post, fake } = await programHarness(true, 1, undefined, {
      ...GATE_STUB,
      handle: async () => new Response(),
      readSession: async () =>
        reading.fault
          ? {
              kind: "fault",
              response: Response.json({ code: "KST_ACCOUNT_STORE_UNAVAILABLE" }, { status: 503 }),
            }
          : {
              kind: "session",
              userId: "u1",
              name: "User",
              email: "user@example.test",
              sessionId: "s1",
              expiresAt: Date.now() + 3_600_000,
              platformRole: null,
              roles: [],
            },
      mintUserAssertion: ({ sub, sid }) => `signed:${sub}:${sid}`,
    });
    const call = () =>
      post(
        "/__karst/program/call",
        {
          revision: 1,
          activationId: "mca1_one",
          entryId: "server:karst-programs/notes/api.ts#save",
          encodedArgs: tuple([{ text: "a" }, 2]),
        },
        { headers: { [USER_ASSERTION_HEADER]: "forged-user-token" } },
      );
    expect((await call()).status).toBe(200);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.mintUserToken?.()).toBe("signed:u1:s1");
    reading.fault = true;
    expect((await call()).status).toBe(503);
    expect(fake.calls).toHaveLength(1);
  });

  it("forwards call, release and status to the port for the issued client", async () => {
    const { post, fake, browser } = await programHarness();
    const called = await post(
      "/__karst/program/call",
      {
        revision: 1,
        activationId: "mca1_one",
        entryId: "server:karst-programs/notes/api.ts#save",
        encodedArgs: tuple([{ text: "a" }, 2]),
      },
      // A client's value never reaches the call: only the gateway states a user.
      { headers: { [USER_ASSERTION_HEADER]: "forged-user-token" } },
    );
    expect(called.status).toBe(200);
    expect(await called.json()).toEqual({
      revision: 1,
      kind: "returned",
      encodedResult: result({ echoed: [{ text: "a" }, 2] }),
    });
    expect(fake.calls).toEqual([
      {
        activationId: "mca1_one",
        browserClientId: browser.browserClientId,
        entryId: "server:karst-programs/notes/api.ts#save",
        args: [{ text: "a" }, 2],
      },
    ]);
    // A page that shows a partial preview marks its call; the owner refuses an entry call then.
    await post(
      "/__karst/program/call",
      {
        revision: 1,
        activationId: "mca1_one",
        entryId: "server:unit",
        encodedArgs: tuple([]),
      },
      { headers: { [PARTIAL_PREVIEW_HEADER]: "1" } },
    );
    expect(fake.calls.at(-1)!.partialPreview).toBe(true);
    const failed = await post("/__karst/program/call", {
      revision: 1,
      activationId: "mca1_one",
      entryId: "server:fail",
      encodedArgs: tuple([]),
    });
    expect(failed.status).toBe(409);
    expect(await failed.json()).toEqual({
      revision: 1,
      kind: "failed",
      error: {
        origin: "refusal",
        name: "ProgramDispatchRefusal",
        message: "retired",
        code: "KST_PROGRAM_DISPATCH_REFUSED",
        fault: "system",
        reason: "retired-activation",
      },
    });
    const released = await post("/__karst/program/release", {
      revision: 1,
      activationIds: ["mca1_one"],
    });
    expect(await released.json()).toEqual({ revision: 1, kind: "released" });
    expect(released.headers.get(PROJECT_BROWSER_PUBLICATION_HEADER)).toBeNull();
    expect(fake.releases).toEqual([
      { browserClientId: browser.browserClientId, activationIds: ["mca1_one"] },
    ]);
    const status = await post("/__karst/program/status", {
      revision: 1,
      programIds: ["notes", "gone", "never"],
    });
    // A missing program has no row; the page reads its absence as `missing`. An ended one
    // has a terminal row with its KST_PROGRAM_ENDED.
    expect(await status.json()).toEqual({
      revision: 1,
      kind: "status",
      statuses: [
        { programId: "notes", head: REVISION, eligibility: "eligible", diagnostics: [] },
        { programId: "gone", head: null, eligibility: "ended", diagnostics: [ENDED_DIAGNOSTIC] },
      ],
    });
    expect(fake.statusCalls).toEqual([["notes", "gone", "never"]]);
  });

  it("carries native argument tuples and unit results, and refuses malformed codec bodies before the port", async () => {
    const { post, fake } = await programHarness();
    for (const native of [
      new URLSearchParams([
        ["name", "Ada"],
        ["name", "Grace"],
      ]),
      new FormData(),
    ]) {
      if (native instanceof FormData) {
        native.append("name", "Ada");
        native.append("name", "Grace");
      }
      const answer = await post("/__karst/program/call", {
        revision: 1,
        activationId: "mca1_one",
        entryId: "server:native",
        encodedArgs: tuple([native]),
      });
      expect(answer.status).toBe(200);
      expect(await answer.json()).toEqual({
        revision: 1,
        kind: "returned",
        encodedResult: result(["Ada", "Grace"]),
      });
      expect(fake.calls.at(-1)!.args[0]).toBeInstanceOf(native.constructor);
    }
    const unit = await post("/__karst/program/call", {
      revision: 1,
      activationId: "mca1_one",
      entryId: "server:unit",
      encodedArgs: tuple([]),
    });
    expect(await unit.json()).toEqual({
      revision: 1,
      kind: "returned",
      encodedResult: result(undefined),
    });
    const before = fake.calls.length;
    for (const encodedArgs of ["invalid", tuple([]) + " ", "karst.server-operation.v1/value\n[]"]) {
      expect(
        (
          await post("/__karst/program/call", {
            revision: 1,
            activationId: "mca1_one",
            entryId: "server:unit",
            encodedArgs,
          })
        ).status,
      ).toBe(400);
    }
    expect(fake.calls).toHaveLength(before);
  });

  // The successor names a release this client was issued; the headers may still name
  // the installed predecessor.
  it("forwards rebind for an issued successor, and refuses one this client was not issued", async () => {
    const { live, post, fake, browser, values, release } = await programHarness(true, 2);
    await live.served.reopen(values[1]!.request, { record: values[1]!.record });
    const successor = (
      (await (
        await live.gateway.handle(
          clientRequest("/__karst/project/snapshot", browser.browserClientId),
        )
      ).json()) as { release: ProjectBrowserReleaseV1 }
    ).release;

    const rebound = await post("/__karst/program/rebind", {
      revision: 1,
      activationId: "mca1_one",
      successor,
    });
    expect(rebound.status).toBe(200);
    expect(await rebound.json()).toEqual({ revision: 1, kind: "rebound" });
    fake.answerRebind({ ok: false, diagnostics: [PROGRAM_PENDING] });
    const refused = await post("/__karst/program/rebind", {
      revision: 1,
      activationId: "mca1_one",
      successor,
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      revision: 1,
      kind: "refused",
      diagnostics: [PROGRAM_PENDING],
    });
    expect(fake.rebindCalls).toEqual([
      { browserClientId: browser.browserClientId, activationId: "mca1_one", successor },
      { browserClientId: browser.browserClientId, activationId: "mca1_one", successor },
    ]);

    const foreign: ProjectBrowserReleaseV1 = {
      ...successor,
      versionId: `b3:${"f".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    };
    const response = await post("/__karst/program/rebind", {
      revision: 1,
      activationId: "mca1_one",
      successor: foreign,
    });
    expect(response.status).toBe(409);
    expect(await response.text()).toBe("project-release-refused");
    expect(
      (await post("/__karst/program/rebind", { revision: 1, activationId: "mca1_one" })).status,
    ).toBe(400);
    expect(
      (
        await post(
          "/__karst/program/rebind",
          { revision: 1, activationId: "mca1_one", successor },
          { headers: { origin: "http://evil.test" } },
        )
      ).status,
    ).toBe(403);
    expect(fake.rebindCalls).toHaveLength(2);

    // Rebinds may name a recent promotion beside the active one; a foreign release has no record.
    expect(live.served.retainedRecord(successor)).toBe(live.served.activeRecord);
    expect(live.served.retainedRecord(release)?.browserRelease.versionId).toBe(
      values[0]!.record.browserRelease.versionId,
    );
    expect(live.served.retainedRecord(foreign)).toBeNull();
  });

  // Head following of one owned activation; the message is spliced in as issued.
  it("forwards update and updated for the requesting client, with coded refusals and exact bodies", async () => {
    const { post, fake, browser, release } = await programHarness();
    const issued = await post("/__karst/program/update", {
      revision: 1,
      activationId: "mca1_one",
    });
    expect(issued.status).toBe(200);
    expect(issued.headers.get(PROJECT_BROWSER_VERSION_HEADER)).toBe(release.versionId);
    expect(await issued.json()).toEqual({
      revision: 1,
      kind: "issued",
      revisionId: REVISION,
      successor: spliced("update"),
    });
    const recorded = await post("/__karst/program/updated", {
      revision: 1,
      activationId: "mca1_one",
      revisionId: REVISION,
    });
    expect(recorded.status).toBe(200);
    expect(await recorded.json()).toEqual({ revision: 1, kind: "recorded" });

    fake.answerUpdate({ ok: false, diagnostics: [PROGRAM_PENDING] });
    fake.answerUpdated({ ok: false, diagnostics: [PROGRAM_PENDING] });
    const refused = await post("/__karst/program/update", {
      revision: 1,
      activationId: "mca1_one",
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      revision: 1,
      kind: "refused",
      diagnostics: [PROGRAM_PENDING],
    });
    const notRecorded = await post("/__karst/program/updated", {
      revision: 1,
      activationId: "mca1_one",
      revisionId: REVISION,
    });
    expect(notRecorded.status).toBe(409);
    expect(await notRecorded.json()).toEqual({
      revision: 1,
      kind: "refused",
      diagnostics: [PROGRAM_PENDING],
    });
    expect(fake.updateCalls).toEqual([
      {
        browserClientId: browser.browserClientId,
        activationId: "mca1_one",
        interpreted: { have: null },
      },
      {
        browserClientId: browser.browserClientId,
        activationId: "mca1_one",
        interpreted: { have: null },
      },
    ]);
    expect(fake.updatedCalls).toEqual([
      { browserClientId: browser.browserClientId, activationId: "mca1_one", revisionId: REVISION },
      { browserClientId: browser.browserClientId, activationId: "mca1_one", revisionId: REVISION },
    ]);

    // Malformed bodies never reach the owner; an owner answer that is not valid is no answer.
    expect(
      (await post("/__karst/program/update", { revision: 1, activationId: "mca1_one", extra: 1 }))
        .status,
    ).toBe(400);
    expect(
      (await post("/__karst/program/updated", { revision: 1, activationId: "mca1_one" })).status,
    ).toBe(400);
    expect(
      (
        await post(
          "/__karst/program/update",
          { revision: 1, activationId: "mca1_one" },
          { headers: { origin: "http://evil.test" } },
        )
      ).status,
    ).toBe(403);
    fake.answerUpdate({
      ok: true,
      revisionId: REVISION,
      successor: new Uint8Array(),
      styleCandidates: [],
    });
    const invalid = await post("/__karst/program/update", {
      revision: 1,
      activationId: "mca1_one",
    });
    expect(invalid.status).toBe(503);
    expect(await invalid.text()).toBe("project-program-unavailable");
    expect(fake.updateCalls).toHaveLength(3);
    expect(fake.updatedCalls).toHaveLength(2);
  });

  // The stream directive of one owned activation; messages are spliced in as issued.
  it("forwards stream directives for the requesting client, with coded refusals and exact bodies", async () => {
    const { post, fake, browser, release } = await programHarness();
    const ask = () => post("/__karst/program/stream", { revision: 1, activationId: "mca1_one" });
    const idle = await ask();
    expect(idle.status).toBe(200);
    expect(idle.headers.get(PROJECT_BROWSER_VERSION_HEADER)).toBe(release.versionId);
    expect(await idle.json()).toEqual({ revision: 1, kind: "idle" });
    fake.answerStream({
      ok: true,
      kind: "streamed",
      streamId: "s1",
      seq: 2,
      revisionId: REVISION,
      successor: message("s"),
      styleCandidates: [],
    });
    expect(await (await ask()).json()).toEqual({
      revision: 1,
      kind: "streamed",
      streamId: "s1",
      seq: 2,
      revisionId: REVISION,
      successor: spliced("s"),
    });
    fake.answerStream({
      ok: true,
      kind: "ended",
      streamId: "s1",
      outcome: "abandoned",
      revisionId: REVISION,
      successor: message("e"),
      styleCandidates: [],
    });
    expect(await (await ask()).json()).toEqual({
      revision: 1,
      kind: "ended",
      streamId: "s1",
      outcome: "abandoned",
      revisionId: REVISION,
      successor: spliced("e"),
    });
    fake.answerStream({ ok: false, diagnostics: [PROGRAM_PENDING] });
    const refused = await ask();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      revision: 1,
      kind: "refused",
      diagnostics: [PROGRAM_PENDING],
    });
    expect(fake.streamCalls).toEqual(
      Array.from({ length: 4 }, () => ({
        browserClientId: browser.browserClientId,
        activationId: "mca1_one",
        interpreted: { have: null },
      })),
    );

    expect((await post("/__karst/program/stream", { revision: 1 })).status).toBe(400);
    expect(
      (
        await post(
          "/__karst/program/stream",
          { revision: 1, activationId: "mca1_one" },
          { headers: { origin: "http://evil.test" } },
        )
      ).status,
    ).toBe(403);
    fake.answerStream({
      ok: true,
      kind: "streamed",
      streamId: "s1",
      seq: 0,
      revisionId: REVISION,
      successor: message("s"),
      styleCandidates: [],
    });
    const invalid = await ask();
    expect(invalid.status).toBe(503);
    expect(await invalid.text()).toBe("project-program-unavailable");
    expect(fake.streamCalls).toHaveLength(5);
  });

  it("sends program changes and stream notices to every browser client's events stream, and ends each subscription with it", async () => {
    const { live, fake, browser } = await programHarness();
    const other = await bootstrap(live.gateway);
    const readers = await Promise.all(
      [browser.browserClientId, other.browserClientId].map(async (clientId) => {
        const response = await live.gateway.handle(
          clientRequest(PROJECT_BROWSER_PATHS_V1.events, clientId, {
            headers: { accept: "text/event-stream" },
          }),
        );
        const reader = response.body!.getReader();
        expect(new TextDecoder().decode((await reader.read()).value)).toContain("event: release");
        return reader;
      }),
    );
    expect(live.gateway.listeners("program")).toBe(2);
    fake.emit("notes");
    fake.emit("notes", true);
    for (const reader of readers) {
      expect(new TextDecoder().decode((await reader.read()).value)).toBe(
        `id: pbe1.project-epoch.0\nevent: program\n` +
          `data: ${JSON.stringify({ revision: 1, kind: "program-changed", programId: "notes" })}\n\n`,
      );
      expect(new TextDecoder().decode((await reader.read()).value)).toBe(
        `id: pbe1.project-epoch.0\nevent: program\n` +
          `data: ${JSON.stringify({ revision: 1, kind: "program-streamed", programId: "notes" })}\n\n`,
      );
      await reader.cancel();
    }
    expect(live.gateway.listeners("program")).toBe(0);
  });

  it("releases every activation of the forgotten clients when the gateway resets", async () => {
    const { live, fake, browser } = await programHarness();
    live.served.reset();
    await vi.waitFor(() => expect(fake.releasedClients).toEqual([browser.browserClientId]));
  });

  /**
   * A gateway whose clients end after 1 s without an open feed, on a clock the case moves.
   * `helmThrows`: Helm's `releaseClient` records the client, then throws.
   */
  async function graceHarness({ helmThrows = false } = {}) {
    const clock = controlledClock();
    const helmReleased: string[] = [];
    let minted = 0;
    const harnessed = await programHarness(true, 1, undefined, undefined, {
      clock,
      clientGraceMs: 1_000,
      mintClientId: () => `pbc1_${String(++minted).padStart(32, "0")}`,
      helm: () =>
        ({
          releaseClient(clientId: string) {
            helmReleased.push(clientId);
            if (helmThrows) throw new Error("Helm is gone");
          },
        }) as never,
    });
    const { live } = harnessed;
    const snapshot = (clientId: string) =>
      live.gateway.handle(clientRequest("/__karst/project/snapshot", clientId));
    const openFeed = async (clientId: string) => {
      const response = await live.gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.events, clientId, {
          headers: { accept: "text/event-stream" },
        }),
      );
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      await reader.read();
      return reader;
    };
    /** Advances the clock, then lets the asynchronous activation release cross. */
    const advance = async (ms: number) => {
      clock.advance(ms);
      await Promise.resolve();
      await Promise.resolve();
    };
    return { ...harnessed, clock, helmReleased, snapshot, openFeed, advance };
  }

  it("ends a served document that never opens a feed after the client grace", async () => {
    const { live, fake, browser, helmReleased, snapshot, advance } = await graceHarness();
    const other = await bootstrap(live.gateway);
    const ids = [browser.browserClientId, other.browserClientId];
    await advance(999);
    for (const clientId of ids) expect((await snapshot(clientId)).status).toBe(200);
    expect(fake.releasedClients).toEqual([]);
    await advance(1);
    // Each served document is a client, and none outlives the grace: the table does not grow per load.
    await vi.waitFor(() => expect(fake.releasedClients).toEqual(ids));
    expect(helmReleased).toEqual(ids);
    for (const clientId of ids) {
      const response = await snapshot(clientId);
      expect([response.status, await response.text()]).toEqual([403, "project-client-refused"]);
      const feed = await live.gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.events, clientId, {
          headers: { accept: "text/event-stream" },
        }),
      );
      expect([feed.status, await feed.text()]).toEqual([403, "project-client-refused"]);
    }
    // A reset after the end releases nothing again.
    live.served.reset();
    await advance(5_000);
    expect(fake.releasedClients).toEqual(ids);
    expect(helmReleased).toEqual(ids);
  });

  it("keeps a client while any feed of it is open and ends it a grace after its last feed closes", async () => {
    const { live, fake, browser, helmReleased, snapshot, openFeed, advance } = await graceHarness();
    const clientId = browser.browserClientId;
    await advance(900);
    // A reconnect within the grace stops the clock.
    const first = await openFeed(clientId);
    const second = await openFeed(clientId);
    await advance(5_000);
    await first.cancel();
    await advance(5_000);
    expect((await snapshot(clientId)).status).toBe(200);
    // The last feed closing starts a whole grace again.
    await second.cancel();
    await advance(999);
    const third = await openFeed(clientId);
    await advance(5_000);
    await third.cancel();
    // A carrier is not a feed: it keeps no client, and the client's end drops its record.
    const carrier = await live.gateway.handle(
      clientRequest(STREAM_MUX_PATH, clientId, {
        headers: { accept: "text/event-stream", [PROJECT_BROWSER_TAB_HEADER]: "tab-1" },
      }),
    );
    expect(live.gateway.carriers.newest("tab-1")).toBe(clientId);
    await advance(999);
    expect((await snapshot(clientId)).status).toBe(200);
    expect(fake.releasedClients).toEqual([]);
    await advance(1);
    await vi.waitFor(() => expect(fake.releasedClients).toEqual([clientId]));
    expect(helmReleased).toEqual([clientId]);
    expect([live.gateway.carriers.of(clientId), live.gateway.carriers.newest("tab-1")]).toEqual([
      undefined,
      undefined,
    ]);
    await carrier.body!.cancel();
    const refused = await snapshot(clientId);
    expect([refused.status, await refused.text()]).toEqual([403, "project-client-refused"]);
  });

  it("does not end a client the gateway reset already forgot", async () => {
    const { live, fake, browser, helmReleased, openFeed, advance, clock } = await graceHarness();
    const feed = await openFeed(browser.browserClientId);
    // The reset closes the open feed; that close leaves no clock running for the forgotten client.
    live.served.reset();
    await vi.waitFor(() => expect(fake.releasedClients).toEqual([browser.browserClientId]));
    await feed.cancel();
    expect(clock.pending()).toBe(0);
    await advance(5_000);
    expect(fake.releasedClients).toEqual([browser.browserClientId]);
    expect(helmReleased).toEqual([browser.browserClientId]);
  });

  it("keeps a client whose feed keeps asking while every answer is 503, and ends it once it stops", async () => {
    const { live, fake, browser, advance } = await graceHarness();
    const clientId = browser.browserClientId;
    const ask = () =>
      live.gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.events, clientId, {
          headers: { accept: "text/event-stream" },
        }),
      );
    // Admissions closed: every feed request is answered 503, and each one is still presence.
    live.served.closeAdmissions();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await advance(900);
      const response = await ask();
      expect(response.status).toBe(503);
      await response.body?.cancel();
    }
    expect(fake.releasedClients).toEqual([]);
    await advance(999);
    expect(fake.releasedClients).toEqual([]);
    await advance(1);
    await vi.waitFor(() => expect(fake.releasedClients).toEqual([clientId]));
    const refused = await ask();
    expect([refused.status, await refused.text()]).toEqual([403, "project-client-refused"]);
  });

  it("ends every client when one release step throws", async () => {
    const { live, fake, browser, helmReleased, snapshot, openFeed, advance } = await graceHarness({
      helmThrows: true,
    });
    const kept = [await bootstrap(live.gateway), await bootstrap(live.gateway)].map(
      (served) => served.browserClientId,
    );
    const feeds = [await openFeed(kept[0]!), await openFeed(kept[1]!)];
    // The grace ends the client with no feed; Helm's throw escapes neither the timer nor the end.
    await advance(1_000);
    await vi.waitFor(() => expect(fake.releasedClients).toEqual([browser.browserClientId]));
    const ended = await snapshot(browser.browserClientId);
    expect([ended.status, await ended.text()]).toEqual([403, "project-client-refused"]);
    // A reset ends every client, although each Helm release throws.
    live.served.reset();
    await vi.waitFor(() =>
      expect(fake.releasedClients).toEqual([browser.browserClientId, ...kept]),
    );
    expect(helmReleased).toEqual([browser.browserClientId, ...kept]);
    for (const clientId of kept) {
      const response = await snapshot(clientId);
      expect([response.status, await response.text()]).toEqual([403, "project-client-refused"]);
    }
    for (const feed of feeds) await feed.cancel();
  });

  it("runs no client clock once the gateway closes", async () => {
    const { live, fake, browser, snapshot, openFeed, advance, clock } = await graceHarness();
    const other = await bootstrap(live.gateway);
    const feed = await openFeed(other.browserClientId);
    live.gateway.close();
    expect(clock.pending()).toBe(0);
    // A feed that closes after the gateway did starts no clock either.
    await feed.cancel();
    expect(clock.pending()).toBe(0);
    await advance(5_000);
    expect(fake.releasedClients).toEqual([]);
    expect((await snapshot(browser.browserClientId)).status).toBe(200);
  });
});

// The application's generation routes and run events.
describe("project browser gateway program generation routes", () => {
  it("routes codec answers, first-wins cancellation and mount failures without changing a named binding", async () => {
    const questions = withOpenQuestions(
      createProgramQuestions({
        programExists: async () => true,
        ownerOf: () => null,
        lower: resolveResultType,
        endEphemeral: () => undefined,
        creatingConversation: async () => undefined,
      }),
    );
    const value = fixture(0);
    const names = {
      resolveMount: () => "bound-report",
      resetName: async () => ({ ok: true as const, programId: "bound-report" }),
      ownerOf: () => null,
      ownersKnown: () => true,
    };
    const live = harness([value], ORIGIN, undefined, undefined, undefined, undefined, undefined, {
      programQuestions: () => questions,
      programNames: () => names,
      programNameHead: async () => "bound-head",
    });
    await live.served.reopen(value.request, { record: value.record });
    const browser = await bootstrap(live.gateway);
    const post = (path: string, body: unknown) =>
      live.gateway.handle(
        clientRequest(path, browser.browserClientId, {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
    const context = { sessionId: "development", toolCallId: "question-call" };
    const held = questions.ask(
      {
        programId: "refund-form",
        result: "{ when: Date }",
        placement: { name: "refund" },
        props: { order: "42" },
      },
      context,
    );
    for (let n = 0; n < 12; n++) await Promise.resolve();
    const question = questions.open(context.sessionId)[0]!;
    const resolved = await (
      await post(PROGRAM_GENERATION_PATHS_V1.resolveName, { revision: 1, name: "refund" })
    ).json();
    expect(resolved).toEqual({
      revision: 1,
      kind: "resolved",
      programId: "bound-report",
      settledHead: "bound-head",
      question,
    });
    const base = `/__karst/program/questions/${question.questionId}`;
    const invalid = encodeOperationResult({ when: "not-a-Date" });
    if (!invalid.ok) throw new Error("invalid fixture did not encode");
    expect(
      await (
        await post(`${base}/submit`, { mountId: "tab-one", encodedValue: invalid.encoded })
      ).json(),
    ).toEqual({ ok: false, issues: [{ path: ["when"], expected: "Date" }] });
    const when = new Date("2026-10-08T14:30:00Z");
    const valid = encodeOperationResult({ when });
    if (!valid.ok) throw new Error("Date did not encode");
    expect(
      await (
        await post(`${base}/submit`, { mountId: "tab-two", encodedValue: valid.encoded })
      ).json(),
    ).toEqual({ ok: true });
    expect(await held).toEqual({ status: "answered", value: { when } });
    expect(await (await post(`${base}/cancel`, { mountId: "tab-one" })).json()).toMatchObject({
      ok: false,
      closed: true,
      diagnostic: { code: "KST_QUESTION_CLOSED" },
    });
    expect(
      await (
        await post(PROGRAM_GENERATION_PATHS_V1.resolveName, { revision: 1, name: "refund" })
      ).json(),
    ).toEqual({
      revision: 1,
      kind: "resolved",
      programId: "bound-report",
      settledHead: "bound-head",
    });
    const failed = questions.ask({ programId: "refund-form", result: "number" }, context);
    for (let n = 0; n < 12; n++) await Promise.resolve();
    const failId = questions.open(context.sessionId)[0]!.questionId;
    const diagnostic = {
      code: "KST_QUESTION_FORM_FAILED",
      fault: "user",
      message: "mount stopped",
      repair: { id: "repair-question-form", params: { reason: "mount-stopped" } },
    };
    expect(
      await (
        await post(`/__karst/program/questions/${failId}/fail`, {
          mountId: "tab-two",
          diagnostic,
        })
      ).json(),
    ).toEqual({ ok: true });
    expect(await failed).toEqual({ status: "cancelled", reason: "form-failed", diagnostic });
    live.served.closeAdmissions("reconciling");
  });
  it("routes a choices question's answer and skip, and refuses an action its kind does not take", async () => {
    const questions = withOpenQuestions(
      createProgramQuestions({
        programExists: async () => true,
        ownerOf: () => null,
        lower: resolveResultType,
        endEphemeral: () => undefined,
        creatingConversation: async () => undefined,
      }),
    );
    const value = fixture(0);
    const live = harness([value], ORIGIN, undefined, undefined, undefined, undefined, undefined, {
      programQuestions: () => questions,
    });
    await live.served.reopen(value.request, { record: value.record });
    const browser = await bootstrap(live.gateway);
    const post = async (path: string, body: unknown) =>
      (
        await live.gateway.handle(
          clientRequest(path, browser.browserClientId, {
            method: "POST",
            headers: { origin: ORIGIN, "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
        )
      ).json();
    const codec = (answer: unknown) => {
      const encoded = encodeOperationResult(answer);
      if (!encoded.ok) throw new Error("answer did not encode");
      return encoded.encoded;
    };
    const asked = {
      questions: [
        { question: "Which direction?", options: [{ label: "Warm" }, { label: "Minimal" }] },
      ],
    };
    const held = questions.askChoices(asked, {
      sessionId: "chat",
      toolCallId: "ask-1",
      conversationOwner: null,
    });
    const form = questions.ask(
      { programId: "refund-form", result: "number", placement: "dialog" },
      { sessionId: "chat", toolCallId: "ask-2" },
    );
    await vi.waitFor(() => expect(questions.open("chat")).toHaveLength(2));
    const choice = questions.open("chat").find((row) => row.kind === "choices")!.questionId;
    const program = questions.open("chat").find((row) => row.kind === "program")!.questionId;
    const action = {
      ok: false,
      diagnostic: {
        code: "KST_QUESTION_REQUEST_INVALID",
        repair: { params: { reason: "action" } },
      },
    };
    expect(
      await post(`/__karst/program/questions/${choice}/cancel`, { mountId: "m" }),
    ).toMatchObject(action);
    expect(
      await post(`/__karst/program/questions/${program}/skip`, { mountId: "m" }),
    ).toMatchObject(action);
    expect(
      await post(`/__karst/program/questions/${choice}/submit`, {
        mountId: "m",
        encodedValue: codec([
          { question: "Which direction?", selected: ["Brutalist"], custom: "" },
        ]),
      }),
    ).toEqual({
      ok: false,
      issues: [{ path: [0, "selected", 0], expected: "one of the question's option labels" }],
    });
    expect(
      await post(`/__karst/program/questions/${choice}/submit`, {
        mountId: "m",
        encodedValue: codec([{ question: "Which direction?", selected: ["Minimal"], custom: "" }]),
      }),
    ).toEqual({ ok: true });
    expect(await held).toEqual({
      status: "answered",
      answers: [{ question: "Which direction?", selected: ["Minimal"], custom: "" }],
    });
    expect(await post(`/__karst/program/questions/${choice}/skip`, { mountId: "m" })).toMatchObject(
      {
        ok: false,
        closed: true,
        diagnostic: { code: "KST_QUESTION_CLOSED" },
      },
    );
    expect(await post(`/__karst/program/questions/${program}/cancel`, { mountId: "m" })).toEqual({
      ok: true,
    });
    expect(await form).toEqual({ status: "cancelled", reason: "user" });
    const skipped = questions.askChoices(asked, {
      sessionId: "chat",
      toolCallId: "ask-3",
      conversationOwner: null,
    });
    await vi.waitFor(() => expect(questions.open("chat")).toHaveLength(1));
    const next = questions.open("chat")[0]!.questionId;
    expect(await post(`/__karst/program/questions/${next}/skip`, { mountId: "m" })).toEqual({
      ok: true,
    });
    expect(await skipped).toEqual({ status: "skipped" });
    live.served.closeAdmissions("reconciling");
  });
  const OTHER_CLIENT = `pbc1_${"2".repeat(32)}`;
  const HEAD = `mpr1_b3:${"a".repeat(32)}` as const;
  const RUN: ProgramRun = Object.freeze({
    runId: "mgr1_1",
    origin: "application" as const,
    status: "running" as const,
    submissions: 1,
    expectedHead: null,
    requestingBrowserClientId: OTHER_CLIENT,
    startedAt: "2026-10-01T00:00:00.000Z",
    settledAt: null,
    settledRevisionId: null,
    diagnostics: [],
  });
  const WIRE_RUN = (({ requestingBrowserClientId: _client, ...rest }) => rest)(RUN);
  const BUSY = Object.freeze({
    code: "KST_PROGRAM_GENERATION_REFUSED",
    fault: "user" as const,
    message: "busy",
    repair: Object.freeze({
      id: "retry-after",
      params: Object.freeze({ reason: "busy", programId: "notes", runId: "mgr1_1" }),
    }),
  });

  function fakeRunner() {
    const calls: Array<{ method: string; request: unknown }> = [];
    const events = createAuthoringEvents(() => undefined);
    let refuse = false;
    let fail = false;
    let join = false;
    const port: ProjectProgramGenerationPort = {
      async generate(request) {
        calls.push({ method: "generate", request });
        if (fail) throw new TypeError("runner fault");
        return refuse
          ? { ok: false, programId: "notes", diagnostic: BUSY, run: RUN }
          : {
              ok: true,
              programId: request.programId ?? "notes-1a2b3c",
              runId: "mgr1_1",
              ...(join ? { joined: true as const } : {}),
            };
      },
      async repair(request) {
        calls.push({ method: "repair", request });
        return { ok: true, programId: request.programId, runId: "mgr1_2" };
      },
      async retry(request) {
        calls.push({ method: "retry", request });
        return { ok: true, programId: request.programId, runId: "mgr1_3" };
      },
      async cancel(request) {
        calls.push({ method: "cancel", request });
        return {
          ok: true,
          programId: request.programId,
          runId: "mgr1_1",
          run: { ...RUN, status: "cancelled", settledAt: "2026-10-01T00:00:01.000Z" },
        };
      },
      async cancelStartedBy(userId) {
        calls.push({ method: "cancelStartedBy", request: userId });
      },
      releaseClient(browserClientId) {
        calls.push({ method: "releaseClient", request: browserClientId });
      },
      async status(request) {
        calls.push({ method: "status", request });
        return {
          programId: request.programId,
          head: null,
          persistence: "durable",
          settledHead: null,
          savedHead: null,
          reservation: "pending",
          run: RUN,
          asking: false,
        };
      },
    };
    return {
      port,
      calls,
      events,
      refuse(next: boolean) {
        refuse = next;
      },
      fail(next: boolean) {
        fail = next;
      },
      join(next: boolean) {
        join = next;
      },
      emit(change: ProgramGenerationChange) {
        events.post({ kind: "program-generation", change });
      },
    };
  }

  /** The saver and lifetime records as the gateway sees them; each answer is the next queued one. */
  function fakeLifetimes() {
    const calls: Array<{ method: string; request: unknown }> = [];
    const saves: Array<Awaited<ReturnType<ProjectProgramLifetimePort["save"]>> | Error> = [];
    const ends: Array<Awaited<ReturnType<ProjectProgramLifetimePort["end"]>>> = [];
    const port: ProjectProgramLifetimePort = {
      async save(request) {
        calls.push({ method: "save", request });
        const next = saves.shift()!;
        if (next instanceof Error) throw next;
        return next;
      },
      async end(programId, cause) {
        calls.push({ method: "end", request: { programId, cause } });
        return ends.shift()!;
      },
    };
    return { port, calls, saves, ends };
  }

  async function generationHarness(
    bound = true,
    options: {
      readonly values?: ReturnType<typeof fixture>[];
      readonly programMountContext?: Parameters<
        typeof createAuthoringGateway
      >[0]["programMountContext"];
    } = {},
  ) {
    const values = options.values ?? [fixture(0)];
    const value = values[0]!;
    const runner = fakeRunner();
    const lifetimes = fakeLifetimes();
    let port: ProjectProgramGenerationPort | undefined = bound ? runner.port : undefined;
    let lifetimePort: ProjectProgramLifetimePort | undefined = bound ? lifetimes.port : undefined;
    type NamePort = NonNullable<
      ReturnType<NonNullable<Parameters<typeof createAuthoringGateway>[0]["programNames"]>>
    >;
    const names = new Map<string, ReturnType<NamePort["resolveMount"]>>();
    const resets: string[] = [];
    const nameChanged = (change: ProgramNameChange) =>
      runner.events.post({ kind: "program-name", change });
    // With auth disabled every request acts on the project's names.
    const namePort: NamePort = {
      ownerOf: () => null,
      ownersKnown: () => true,
      resolveMount: (owner, name) => (owner === null ? (names.get(name) ?? null) : null),
      resetName: async (owner, name) => {
        expect(owner).toBeNull();
        resets.push(name);
        const programId = names.get(name) ?? null;
        names.delete(name);
        if (programId !== null) nameChanged({ kind: "freed", name, programId, ownerUserId: null });
        return { ok: true, programId };
      },
    };
    let minted = 0;
    const live = harness(values, ORIGIN, undefined, undefined, undefined, undefined, undefined, {
      programGeneration: () => port,
      programLifetimes: () => lifetimePort,
      programNames: () => (bound ? namePort : undefined),
      ...(options.programMountContext === undefined
        ? {}
        : { programMountContext: options.programMountContext }),
      mintClientId: () => `pbc1_${String(++minted).repeat(32)}`,
      events: runner.events,
    });
    await live.served.reopen(value.request, { record: value.record });
    const browser = await bootstrap(live.gateway);
    // No release headers: a generation request does not depend on the page's installed release.
    const post = (
      path: string,
      body: unknown,
      init: { clientId?: string; headers?: Record<string, string> } = {},
    ) =>
      live.gateway.handle(
        clientRequest(path, init.clientId ?? browser.browserClientId, {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json", ...init.headers },
          body: JSON.stringify(body),
        }),
      );
    return {
      live,
      runner,
      lifetimes,
      browser,
      post,
      names,
      nameChanged,
      resets,
      bind(next: ProjectProgramGenerationPort | undefined) {
        port = next;
      },
      bindLifetimes() {
        lifetimePort = lifetimes.port;
      },
    };
  }

  it("answers 404 while the runner is unbound and refuses a foreign origin, an unknown client and a non-JSON body", async () => {
    const { post, bind, runner } = await generationHarness(false);
    for (const path of Object.values(PROGRAM_GENERATION_PATHS_V1)) {
      const response = await post(path, {});
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("project-program-unavailable");
    }
    bind(runner.port);
    // Save and release are the lifetime port's: still unbound.
    for (const path of [PROGRAM_GENERATION_PATHS_V1.save, PROGRAM_GENERATION_PATHS_V1.release]) {
      expect((await post(path, { revision: 1, programId: "notes" })).status).toBe(404);
    }
    const asked = { revision: 1, prompt: "a notes tool", name: "notes" };
    expect(
      (
        await post(PROGRAM_GENERATION_PATHS_V1.generate, asked, {
          headers: { origin: "http://evil.test" },
        })
      ).status,
    ).toBe(403);
    const unknown = await post(PROGRAM_GENERATION_PATHS_V1.generate, asked, {
      clientId: `pbc1_${"9".repeat(32)}`,
    });
    expect(unknown.status).toBe(403);
    expect(await unknown.text()).toBe("project-client-refused");
    expect(
      (
        await post(PROGRAM_GENERATION_PATHS_V1.generate, asked, {
          headers: { "content-type": "text/plain" },
        })
      ).status,
    ).toBe(415);
    expect(runner.calls).toEqual([]);
    const started = await post(PROGRAM_GENERATION_PATHS_V1.generate, asked);
    expect(started.status).toBe(200);
    expect(started.headers.get(PROJECT_BROWSER_VERSION_HEADER)).toBeNull();
    expect(await started.json()).toEqual({
      revision: 1,
      kind: "started",
      programId: "notes-1a2b3c",
      runId: "mgr1_1",
    });
  });

  it("says when a named create joined another caller's create (its prompt was not run)", async () => {
    const { post, runner } = await generationHarness();
    runner.join(true);
    const joined = await post(PROGRAM_GENERATION_PATHS_V1.generate, {
      revision: 1,
      prompt: "a notes tool",
      name: "notes",
    });
    expect(joined.status).toBe(200);
    expect(await joined.json()).toEqual({
      revision: 1,
      kind: "started",
      programId: "notes-1a2b3c",
      runId: "mgr1_1",
      joined: true,
    });
  });

  it("binds the requesting browser client from the verified request, never from the body", async () => {
    const { post, runner, browser } = await generationHarness();
    const forged = await post(PROGRAM_GENERATION_PATHS_V1.generate, {
      revision: 1,
      prompt: "a notes tool",
      requestingBrowserClientId: OTHER_CLIENT,
    });
    expect(forged.status).toBe(400);
    expect(await forged.text()).toBe("project-program-invalid");
    expect(runner.calls).toEqual([]);
    expect(
      (
        await post(PROGRAM_GENERATION_PATHS_V1.generate, {
          revision: 1,
          prompt: "add tags",
          programId: "notes",
          expectedHead: HEAD,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await post(PROGRAM_GENERATION_PATHS_V1.repair, {
          revision: 1,
          programId: "notes",
          origin: "application",
          problem: "TypeError at render",
          expectedHead: HEAD,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await post(PROGRAM_GENERATION_PATHS_V1.retry, {
          revision: 1,
          programId: "notes",
          expectedHead: null,
        })
      ).status,
    ).toBe(200);
    // A named create carries its persistence, name and interactivity to the runner.
    expect(
      (
        await post(PROGRAM_GENERATION_PATHS_V1.generate, {
          revision: 1,
          prompt: "churn",
          persistence: "ephemeral",
          name: "req-7",
          interactive: true,
        })
      ).status,
    ).toBe(200);
    expect(runner.calls).toEqual([
      {
        method: "generate",
        request: {
          prompt: "add tags",
          origin: "application",
          programId: "notes",
          expectedHead: HEAD,
          requestingBrowserClientId: browser.browserClientId,
        },
      },
      {
        method: "repair",
        request: {
          programId: "notes",
          origin: "application",
          problem: "TypeError at render",
          expectedHead: HEAD,
          requestingBrowserClientId: browser.browserClientId,
        },
      },
      {
        method: "retry",
        request: {
          programId: "notes",
          expectedHead: null,
          requestingBrowserClientId: browser.browserClientId,
        },
      },
      {
        method: "generate",
        request: {
          prompt: "churn",
          origin: "application",
          persistence: "ephemeral",
          name: "req-7",
          interactive: true,
          requestingBrowserClientId: browser.browserClientId,
        },
      },
    ]);
  });

  it("refuses malformed requests before the runner: unknown fields, another repair origin, a lone expectedHead", async () => {
    const { post, runner } = await generationHarness();
    const invalid = [
      [PROGRAM_GENERATION_PATHS_V1.generate, { revision: 1, prompt: "   " }],
      [PROGRAM_GENERATION_PATHS_V1.generate, { revision: 1, prompt: "x", expectedHead: HEAD }],
      [PROGRAM_GENERATION_PATHS_V1.generate, { revision: 1, prompt: "x", programId: "Not A Slug" }],
      [PROGRAM_GENERATION_PATHS_V1.generate, { revision: 1, prompt: "x", persistence: "forever" }],
      [PROGRAM_GENERATION_PATHS_V1.generate, { revision: 1, prompt: "x", name: "" }],
      [
        PROGRAM_GENERATION_PATHS_V1.generate,
        { revision: 1, prompt: "x", name: "n", programId: "notes" },
      ],
      [PROGRAM_GENERATION_PATHS_V1.generate, { revision: 1, prompt: "x", requestId: "removed" }],
      [
        PROGRAM_GENERATION_PATHS_V1.generate,
        { revision: 1, prompt: "x", name: "n", interactive: false },
      ],
      [
        PROGRAM_GENERATION_PATHS_V1.repair,
        { revision: 1, programId: "notes", origin: "helm-repair" },
      ],
      [PROGRAM_GENERATION_PATHS_V1.cancel, { revision: 1, programId: "notes", extra: true }],
      [PROGRAM_GENERATION_PATHS_V1.generation, { revision: 2, programId: "notes" }],
    ] as const;
    for (const [path, body] of invalid) {
      const response = await post(path, body);
      expect(response.status, `${path} ${JSON.stringify(body)}`).toBe(400);
    }
    expect(runner.calls).toEqual([]);
  });

  it("resolves and resets names, and refuses reset of an ID before touching the registry", async () => {
    const { post, names, resets } = await generationHarness();
    const resolve = () =>
      post(PROGRAM_GENERATION_PATHS_V1.resolveName, { revision: 1, name: "dashboard" });
    expect(await (await resolve()).json()).toEqual({
      revision: 1,
      kind: "resolved",
      programId: null,
    });
    names.set("dashboard", "notes");
    expect(await (await resolve()).json()).toEqual({
      revision: 1,
      kind: "resolved",
      programId: "notes",
    });
    const refused = await post(PROGRAM_GENERATION_PATHS_V1.reset, {
      revision: 1,
      programId: "notes",
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      kind: "refused",
      programId: "notes",
      diagnostic: { code: "KST_RESET_ON_ID_MOUNT" },
    });
    expect(resets).toEqual([]);
    expect(
      await (
        await post(PROGRAM_GENERATION_PATHS_V1.reset, { revision: 1, name: "dashboard" })
      ).json(),
    ).toEqual({ revision: 1, kind: "reset", programId: "notes" });
    expect(await (await resolve()).json()).toMatchObject({ programId: null });
    for (const body of [
      { revision: 1, name: "" },
      { revision: 1 },
      { revision: 1, name: "dashboard", programId: "notes" },
    ]) {
      expect((await post(PROGRAM_GENERATION_PATHS_V1.reset, body)).status).toBe(400);
    }
  });

  it("broadcasts name bindings and frees to every browser, and removes event listeners on close", async () => {
    const { live, browser, nameChanged, post, names } = await generationHarness();
    const response = await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_PATHS_V1.events, browser.browserClientId, {
        headers: { accept: "text/event-stream" },
      }),
    );
    const reader = response.body!.getReader();
    await reader.read();
    expect(live.gateway.listeners("program-name")).toBe(1);
    names.set("dashboard", "notes");
    nameChanged({ kind: "bound", name: "dashboard", programId: "notes", ownerUserId: null });
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(
      JSON.stringify({
        revision: 1,
        kind: "program-name-bound",
        name: "dashboard",
        programId: "notes",
      }),
    );
    await post(PROGRAM_GENERATION_PATHS_V1.reset, { revision: 1, name: "dashboard" });
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(
      JSON.stringify({
        revision: 1,
        kind: "program-name-freed",
        name: "dashboard",
        programId: "notes",
      }),
    );
    await reader.cancel();
    expect(live.gateway.listeners("program-name")).toBe(0);
  });

  it("resolves a retained page's mount against its exact issued accepted image", async () => {
    const a = fixture(0);
    const b = fixture(1);
    const address = {
      container: { kind: "module" as const, modulePath: "app/main.tsx" },
      siteId: "s1",
    };
    const context = {
      modulePath: "app/main.tsx",
      moduleSource: "export function App() {}",
      propsExpression: "{ order, onDone }",
    };
    const resolved: unknown[] = [];
    const { live, post, runner, browser } = await generationHarness(true, {
      values: [a, b],
      programMountContext: async (selector, site) => {
        resolved.push({ selector, site });
        return site.siteId === "s1" ? context : null;
      },
    });
    await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, browser.browserClientId),
    );
    await live.served.reopen(b.request, { record: b.record });
    const generateAt = (releaseImageId: string, site = address) =>
      post(PROGRAM_GENERATION_PATHS_V1.generate, {
        revision: 1,
        prompt: "show order",
        name: "order-report",
        site: { address: site, releaseImageId },
      });
    expect((await generateAt(a.clientImageId)).status).toBe(200);
    expect(resolved).toEqual([
      {
        selector: {
          acceptedRevisionId: a.record.acceptedRevisionId,
          acceptedRecordId: a.record.acceptedRecordId,
        },
        site: address,
      },
    ]);
    expect(runner.calls).toEqual([
      {
        method: "generate",
        request: {
          origin: "application",
          prompt: "show order",
          name: "order-report",
          requestingBrowserClientId: browser.browserClientId,
          mountContext: context,
        },
      },
    ]);
    const unissued = await generateAt(b.clientImageId);
    expect(unissued.status).toBe(409);
    expect(await unissued.json()).toMatchObject({
      diagnostic: { code: "KST_PROGRAM_MOUNT_IMAGE_UNAVAILABLE" },
    });
    const unresolved = await generateAt(a.clientImageId, { ...address, siteId: "s2" });
    expect(unresolved.status).toBe(409);
    expect(await unresolved.json()).toMatchObject({
      diagnostic: { code: "KST_PROGRAM_MOUNT_SITE_UNRESOLVED" },
    });
    const unknown = await generateAt(`b3:${"f".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);
    expect(unknown.status).toBe(409);
    expect(await unknown.json()).toMatchObject({
      diagnostic: { code: "KST_PROGRAM_MOUNT_IMAGE_UNAVAILABLE" },
    });
    const coldArtifact = await generateAt(a.module.digest);
    expect(coldArtifact.status).toBe(409);
    expect(await coldArtifact.json()).toMatchObject({
      diagnostic: { code: "KST_PROGRAM_MOUNT_IMAGE_UNAVAILABLE" },
    });
    expect(runner.calls).toHaveLength(1);
    expect(resolved).toHaveLength(2);
    await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, browser.browserClientId),
    );
    expect((await generateAt(b.clientImageId)).status).toBe(200);
    expect(resolved.at(-1)).toEqual({
      selector: {
        acceptedRevisionId: b.record.acceptedRevisionId,
        acceptedRecordId: b.record.acceptedRecordId,
      },
      site: address,
    });
  });

  it("resolves shared executable authority at the client's installed accepted occurrence", async () => {
    // Source-only edits share authority while source-map changes give their cold modules new bytes.
    const clientImageId = digest(enc.encode("shared-client-authority"));
    const values = [0, 1, 2].map((seq) =>
      fixture(seq, false, {
        clientImageId,
        moduleSource: `export default 0;\n//# sourceMappingURL=accepted-${seq}.map`,
      }),
    );
    expect(new Set(values.map((value) => value.module.digest)).size).toBe(3);
    const contexts = values.map((_, seq) => ({
      modulePath: "app/main.tsx",
      moduleSource: `// accepted source ${seq}\nexport function App() {}`,
      propsExpression: "{ order }",
    }));
    const resolved: AcceptedProjectRevisionSelectorV2[] = [];
    const { live, post, runner, browser } = await generationHarness(true, {
      values,
      programMountContext: async (selector) => {
        resolved.push(selector);
        return contexts[
          values.findIndex((value) => value.record.acceptedRecordId === selector.acceptedRecordId)
        ]!;
      },
    });
    const snapshot = async () =>
      (await (
        await live.gateway.handle(
          clientRequest(PROJECT_BROWSER_PATHS_V1.snapshot, browser.browserClientId),
        )
      ).json()) as ProjectBrowserSnapshotV1;
    const install = async (state: ProjectBrowserSnapshotV1) => {
      const response = await post(
        PROJECT_BROWSER_PATHS_V1.clientState,
        {
          revision: 1,
          kind: "installed",
          cursor: state.cursor,
          projectId: state.release.projectId,
          versionId: state.release.versionId,
        },
        { headers: releaseHeaders(state.release) },
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ kind: "installed-eligible" });
    };
    const generate = () =>
      post(PROGRAM_GENERATION_PATHS_V1.generate, {
        revision: 1,
        name: "order-report",
        prompt: "show order",
        site: {
          releaseImageId: clientImageId,
          address: { container: { kind: "module", modulePath: "app/main.tsx" }, siteId: "s1" },
        },
      });
    await install(await snapshot());
    await live.served.reopen(values[1]!.request, { record: values[1]!.record });
    const next = await snapshot();
    expect((await generate()).status).toBe(200);
    expect(resolved.at(-1)?.acceptedRecordId).toBe(values[0]!.record.acceptedRecordId);
    await install(next);
    expect((await generate()).status).toBe(200);
    expect(resolved.at(-1)?.acceptedRecordId).toBe(values[1]!.record.acceptedRecordId);
    expect(runner.calls.at(-1)).toMatchObject({ request: { mountContext: contexts[1] } });
    await live.served.reopen(values[2]!.request, { record: values[2]!.record });
    await snapshot();
    expect((await generate()).status).toBe(200);
    expect(resolved.at(-1)?.acceptedRecordId).toBe(values[1]!.record.acceptedRecordId);
  });

  it("serves Helm workspace's repair as the helm-repair origin against a required displayed head", async () => {
    // The panel restates the routes it posts to; they are the gateway's.
    expect(PROGRAM_WORKSPACE_GENERATION_PATHS_V1).toEqual({
      generation: PROGRAM_GENERATION_PATHS_V1.generation,
      cancel: PROGRAM_GENERATION_PATHS_V1.cancel,
      retry: PROGRAM_GENERATION_PATHS_V1.retry,
      repair: PROGRAM_GENERATION_PATHS_V1.helmRepair,
      save: PROGRAM_GENERATION_PATHS_V1.save,
    });
    const { post, runner, browser } = await generationHarness();
    for (const body of [
      { revision: 1, programId: "notes" },
      { revision: 1, programId: "notes", expectedHead: HEAD, origin: "application" },
      { revision: 1, programId: "notes", expectedHead: null },
    ]) {
      expect(
        (await post(PROGRAM_GENERATION_PATHS_V1.helmRepair, body)).status,
        JSON.stringify(body),
      ).toBe(400);
    }
    expect(runner.calls).toEqual([]);
    const started = await post(PROGRAM_GENERATION_PATHS_V1.helmRepair, {
      revision: 1,
      programId: "notes",
      expectedHead: HEAD,
      problem: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED: the program threw",
    });
    expect(started.status).toBe(200);
    expect(ownProgramWorkspaceStartV1("notes", await started.json())).toEqual({
      kind: "started",
      programId: "notes",
      runId: "mgr1_2",
    });
    // The application route stays application-only.
    expect(
      (
        await post(PROGRAM_GENERATION_PATHS_V1.repair, {
          revision: 1,
          programId: "notes",
          expectedHead: HEAD,
        })
      ).status,
    ).toBe(200);
    expect(runner.calls).toEqual([
      {
        method: "repair",
        request: {
          programId: "notes",
          origin: "helm-repair",
          expectedHead: HEAD,
          problem: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED: the program threw",
          requestingBrowserClientId: browser.browserClientId,
        },
      },
      {
        method: "repair",
        request: {
          programId: "notes",
          origin: "application",
          expectedHead: HEAD,
          requestingBrowserClientId: browser.browserClientId,
        },
      },
    ]);
    // The panel decodes the status and a refusal with its own decoders.
    const status = await post(PROGRAM_GENERATION_PATHS_V1.generation, {
      revision: 1,
      programId: "notes",
    });
    expect(ownProgramWorkspaceGenerationV1("notes", await status.json()).run?.runId).toBe("mgr1_1");
    runner.refuse(true);
    const refused = await post(PROGRAM_GENERATION_PATHS_V1.generate, {
      revision: 1,
      prompt: "again",
      programId: "notes",
    });
    expect(ownProgramWorkspaceStartV1("notes", await refused.json())).toMatchObject({
      kind: "refused",
      diagnostic: { code: "KST_PROGRAM_GENERATION_REFUSED" },
      run: { runId: "mgr1_1", status: "running" },
    });
  });

  it("answers refusals as coded data (409), status and cancel without the requesting client id, a throw as 503", async () => {
    const { post, runner } = await generationHarness();
    runner.refuse(true);
    const refused = await post(PROGRAM_GENERATION_PATHS_V1.generate, {
      revision: 1,
      prompt: "again",
      programId: "notes",
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      revision: 1,
      kind: "refused",
      programId: "notes",
      diagnostic: BUSY,
      run: WIRE_RUN,
    });
    const status = await post(PROGRAM_GENERATION_PATHS_V1.generation, {
      revision: 1,
      programId: "notes",
    });
    expect(status.status).toBe(200);
    expect(await status.json()).toEqual({
      revision: 1,
      kind: "generation",
      programId: "notes",
      head: null,
      persistence: "durable",
      settledHead: null,
      savedHead: null,
      reservation: "pending",
      run: WIRE_RUN,
      asking: false,
    });
    const cancelled = await post(PROGRAM_GENERATION_PATHS_V1.cancel, {
      revision: 1,
      programId: "notes",
      runId: "mgr1_1",
    });
    expect(await cancelled.json()).toEqual({
      revision: 1,
      kind: "cancelled",
      programId: "notes",
      runId: "mgr1_1",
      run: { ...WIRE_RUN, status: "cancelled", settledAt: "2026-10-01T00:00:01.000Z" },
    });
    expect(runner.calls.slice(1).map((call) => call.request)).toEqual([
      { programId: "notes" },
      { programId: "notes", runId: "mgr1_1" },
    ]);
    runner.fail(true);
    const failed = await post(PROGRAM_GENERATION_PATHS_V1.generate, {
      revision: 1,
      prompt: "x",
      name: "notes",
    });
    expect(failed.status).toBe(503);
    expect(await failed.text()).toBe("project-program-unavailable");
  });

  it("reports a program's persistence with its settled and saved heads", async () => {
    const { post, runner, bind } = await generationHarness();
    let answer: Awaited<ReturnType<ProjectProgramGenerationPort["status"]>> = {
      programId: "notes",
      head: HEAD,
      persistence: "ephemeral",
      settledHead: HEAD,
      savedHead: null,
      reservation: "fulfilled",
      run: null,
      asking: true,
    };
    bind({
      ...runner.port,
      async status() {
        return answer;
      },
    });
    const status = await post(PROGRAM_GENERATION_PATHS_V1.generation, {
      revision: 1,
      programId: "notes",
    });
    // `asking` is encoded from the runner's status.
    expect(await status.json()).toEqual({
      revision: 1,
      kind: "generation",
      programId: "notes",
      head: HEAD,
      persistence: "ephemeral",
      settledHead: HEAD,
      savedHead: null,
      reservation: "fulfilled",
      run: null,
      asking: true,
    });
    // The panel decodes the same fields.
    answer = { ...answer, persistence: "durable", savedHead: HEAD };
    const durable = await post(PROGRAM_GENERATION_PATHS_V1.generation, {
      revision: 1,
      programId: "notes",
    });
    expect(ownProgramWorkspaceGenerationV1("notes", await durable.json())).toMatchObject({
      persistence: "durable",
      settledHead: HEAD,
      savedHead: HEAD,
      asking: true,
    });
    // A runner answer naming a saved head while ephemeral is no answer.
    answer = { ...answer, persistence: "ephemeral" };
    expect(
      (await post(PROGRAM_GENERATION_PATHS_V1.generation, { revision: 1, programId: "notes" }))
        .status,
    ).toBe(503);
  });

  it("serves every program route at its own path", () => {
    const paths = [
      ...Object.values(PROGRAM_PATHS_V1),
      ...Object.values(PROGRAM_GENERATION_PATHS_V1),
      ...Object.values(PROGRAM_WORKSPACE_PATHS_V1),
    ];
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("serves the provider's save against the settled head and release as the released end cause", async () => {
    const { post, lifetimes, runner } = await generationHarness();
    const OTHER = `mpr1_b3:${"b".repeat(32)}` as const;
    const stale = Object.freeze({
      code: "KST_PROGRAM_HEAD_CONFLICT",
      fault: "user" as const,
      message: "stale",
      repair: Object.freeze({
        id: "refresh-program-head",
        params: Object.freeze({ reason: "stale-head", programId: "notes", currentHead: OTHER }),
      }),
    });
    const unsettled = Object.freeze({
      code: "KST_PROGRAM_SAVE_UNSETTLED",
      fault: "system" as const,
      message: "unknown",
      repair: Object.freeze({
        id: "recover-program",
        params: Object.freeze({ reason: "unknown", programId: "notes" }),
      }),
    });
    lifetimes.saves.push(
      {
        kind: "saved",
        revision: { revisionId: HEAD } as never,
        head: HEAD,
        isHead: true,
        resumed: false,
      } as never,
      { kind: "refused", currentHead: OTHER, diagnostics: [stale] } as never,
      { kind: "unsettled", diagnostic: unsettled } as never,
      new TypeError("saver fault"),
    );
    const save = () =>
      post(PROGRAM_GENERATION_PATHS_V1.save, {
        revision: 1,
        programId: "notes",
        expectedHead: HEAD,
      });
    const saved = await save();
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({
      revision: 1,
      kind: "saved",
      programId: "notes",
      savedHead: HEAD,
    });
    const refused = await save();
    expect(refused.status).toBe(409);
    // The panel reads the same answer with its own decoder.
    expect(ownProgramWorkspaceSaveV1("notes", await refused.json())).toEqual({
      kind: "refused",
      programId: "notes",
      diagnostic: stale,
      run: null,
    });
    expect(await (await save()).json()).toMatchObject({
      kind: "refused",
      diagnostic: { code: "KST_PROGRAM_SAVE_UNSETTLED" },
    });
    expect((await save()).status).toBe(503);
    expect(lifetimes.calls).toEqual(
      Array.from({ length: 4 }, () => ({
        method: "save",
        request: { programId: "notes", expectedHead: HEAD },
      })),
    );

    lifetimes.calls.length = 0;
    lifetimes.ends.push(
      {
        ok: true,
        programId: "notes",
        persistence: "ephemeral",
        teardown: new Promise(() => undefined),
      } as never,
      { ok: true, programId: "notes", persistence: "durable" } as never,
      { ok: false, programId: "notes", diagnostic: ENDED_DIAGNOSTIC } as never,
    );
    const release = () =>
      post(PROGRAM_GENERATION_PATHS_V1.release, { revision: 1, programId: "notes" });
    // Release answers once the program ended, though its teardown never settles here.
    expect(await (await release()).json()).toEqual({
      revision: 1,
      kind: "released",
      programId: "notes",
      persistence: "ephemeral",
    });
    expect(await (await release()).json()).toEqual({
      revision: 1,
      kind: "released",
      programId: "notes",
      persistence: "durable",
    });
    const ended = await release();
    expect(ended.status).toBe(409);
    expect(await ended.json()).toEqual({
      revision: 1,
      kind: "refused",
      programId: "notes",
      diagnostic: ENDED_DIAGNOSTIC,
      run: null,
    });
    expect(lifetimes.calls).toEqual(
      Array.from({ length: 3 }, () => ({
        method: "end",
        request: { programId: "notes", cause: "released" },
      })),
    );

    // Malformed requests never reach the port; nothing reaches the runner.
    lifetimes.calls.length = 0;
    for (const [path, body] of [
      [PROGRAM_GENERATION_PATHS_V1.save, { revision: 1, programId: "notes" }],
      [PROGRAM_GENERATION_PATHS_V1.save, { revision: 1, programId: "notes", expectedHead: "head" }],
      [PROGRAM_GENERATION_PATHS_V1.release, { revision: 1, programId: "Not A Slug" }],
      [
        PROGRAM_GENERATION_PATHS_V1.release,
        { revision: 1, programId: "notes", cause: "discarded" },
      ],
    ] as const) {
      expect((await post(path, body)).status, `${path} ${JSON.stringify(body)}`).toBe(400);
    }
    expect(lifetimes.calls).toEqual([]);
    expect(runner.calls).toEqual([]);
  });

  it("sends every run change to every client's events stream and ends the subscription with it", async () => {
    const { live, runner, browser } = await generationHarness();
    const other = await bootstrap(live.gateway);
    expect(other.browserClientId).not.toBe(browser.browserClientId);
    const open = async (clientId: string) => {
      const response = await live.gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.events, clientId, {
          headers: { accept: "text/event-stream" },
        }),
      );
      const reader = response.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toContain("event: release");
      return reader;
    };
    const readers = [await open(browser.browserClientId), await open(other.browserClientId)];
    expect(live.gateway.listeners("program-generation")).toBe(2);
    runner.emit({
      programId: "notes",
      run: { ...RUN, status: "settled", settledRevisionId: HEAD },
    });
    for (const reader of readers) {
      expect(new TextDecoder().decode((await reader.read()).value)).toBe(
        `id: pbe1.project-epoch.0\nevent: program\n` +
          `data: ${JSON.stringify({
            revision: 1,
            kind: "program-generation-changed",
            programId: "notes",
            runId: "mgr1_1",
            status: "settled",
          })}\n\n`,
      );
    }
    for (const reader of readers) await reader.cancel();
    expect(live.gateway.listeners("program-generation")).toBe(0);
  });
});

describe("project browser gateway program workspace routes", () => {
  const DURABLE = {
    acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
  } as AcceptedProjectRevisionSelectorV2;
  const APP = {
    "src/Row.tsx": `export function Row(props: { label: string }) { return <li>{props.label}</li>; }\n`,
  };
  const MAIN = "karst-programs/orders/Main.tsx";
  const V1 = `import { Row } from "../../src/Row";
export function Orders() { return <ul><Row label="orders" /></ul>; }
`;
  const V2 = V1.replace(`label="orders"`, `label="all orders"`);
  const files = (source: string) => [{ path: MAIN, source }];

  /** The runtime's composition: a real program service, generation store and ingress behind the port. */
  /**
   * `clock`: the program grace (1 s) and the client grace (10 s) run on it, and a client's end
   * reaches a generation runner that records it.
   */
  async function workspaceHarness(bound = true, clock?: ReturnType<typeof controlledClock>) {
    const root = await mkdtemp(join(tmpdir(), "karst-program-workspace-"));
    const project = Object.freeze({ root, karstDirectory: join(root, ".karst") });
    await mkdir(join(project.karstDirectory, "state"), { recursive: true });
    const lease = await acquireProjectMutationLease(project);
    const encoder = new TextEncoder();
    const history: ProgramServicePorts["history"] = {
      readCatalogRecords: () => new Map(),
      accepted: () => ({ ...DURABLE }) as unknown as AcceptedProjectRevisionV3,
      loadAcceptedRevision: async (at) =>
        ({
          kind: "loaded",
          value: { ...at, admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1 },
          material: {
            source: {
              revision: 1,
              files: Object.entries(APP).map(([path, source]) => ({
                path,
                kind: "module",
                bytes: encoder.encode(source),
              })),
            },
          },
          work: {},
        }) as never,
    };
    const service = createProgramService({
      ids: permissiveProgramIdsForTest,
      store: new FsProgramStore(project, lease, {
        projectId: "local-app:workspace" as ProjectInstanceId,
        material: programMaterialCodecV1(),
      }),
      history,
      dependencies: async () => ({ dependsOn: () => false }),
    });
    const generation = new FsProgramGenerationStore(project, lease, {
      createCheck: permissiveCreateCheckForTest,
      programHead: async (programId) => (await service.open(programId))?.head.revisionId ?? null,
    });
    const ingress = createProgramIngress({
      service,
      restore: createProgramRestore(service),
      generation,
      save: (request) => service.saveEphemeral(request, async () => undefined),
    });
    // Real lifetime records over the durable store: a saved program reports durable, an unknown one KST_PROGRAM_HEAD_CONFLICT.
    const lifetimes = createProgramLifetimes({
      durable: service,
      ...(clock === undefined ? {} : { clock, programGraceMs: 1_000 }),
    });
    const make = () =>
      createProgramWorkspace({ ingress, ports: { service, generation }, lifetimes });
    let port: ProgramWorkspacePort | undefined = bound ? make() : undefined;
    const value = fixture(0);
    const runsReleased: string[] = [];
    const live = harness([value], ORIGIN, undefined, undefined, undefined, undefined, undefined, {
      programWorkspace: () => port,
      ...(clock === undefined
        ? {}
        : {
            clock,
            clientGraceMs: 10_000,
            programGeneration: () =>
              ({
                releaseClient: (browserClientId: string) => runsReleased.push(browserClientId),
              }) as never,
          }),
    });
    await live.served.reopen(value.request, { record: value.record });
    const browser = await bootstrap(live.gateway);
    /** `origin: null` sends no Origin header. */
    const post = (
      path: string,
      body: unknown,
      init: { clientId?: string; origin?: string | null; headers?: Record<string, string> } = {},
    ) =>
      live.gateway.handle(
        clientRequest(path, init.clientId ?? browser.browserClientId, {
          method: "POST",
          headers: {
            ...(init.origin === null ? {} : { origin: init.origin ?? ORIGIN }),
            "content-type": "application/json",
            ...init.headers,
          },
          body: JSON.stringify(body),
        }),
      );
    const close = async () => {
      await lease.close().catch(() => undefined);
      await rm(root, { recursive: true, force: true });
    };
    return {
      ingress,
      service,
      generation,
      lifetimes,
      live,
      browser,
      runsReleased,
      post,
      close,
      bind() {
        port = make();
      },
    };
  }

  it("an author request whose client ends while its body arrives is refused and takes no reference", async () => {
    const clock = controlledClock();
    const lane = await workspaceHarness(true, clock);
    try {
      let send!: (text: string) => void;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          send = (text) => {
            controller.enqueue(new TextEncoder().encode(text));
            controller.close();
          };
        },
      });
      const pending = lane.live.gateway.handle(
        clientRequest(PROGRAM_WORKSPACE_PATHS_V1.view, lane.browser.browserClientId, {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body,
          duplex: "half",
        } as RequestInit),
      );
      await new Promise((resolve) => setTimeout(resolve, 10));
      // The client's grace runs out while the body is still arriving; its end crosses first.
      clock.advance(10_000);
      await vi.waitFor(() => expect(lane.runsReleased).toEqual([lane.browser.browserClientId]));
      const held = "held-0c0c0c" as ProgramId;
      lane.lifetimes.start(held, "application");
      send(JSON.stringify({ revision: 1, programId: held, open: true }));
      const response = await pending;
      expect([response.status, await response.text()]).toEqual([403, "project-client-refused"]);
      clock.advance(1_000);
      await vi.waitFor(() =>
        expect(lane.lifetimes.ended(held)).toMatchObject({
          repair: { params: { reason: "closed" } },
        }),
      );
    } finally {
      await lane.close();
    }
  });

  it("Helm's open view keeps an application-created program in any state; closing it, or its client's end, starts the grace", async () => {
    const clock = controlledClock();
    const lane = await workspaceHarness(true, clock);
    /** Advances the clock, then lets the crossings and ends it started answer. */
    const advance = async (ms: number) => {
      clock.advance(ms);
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 10));
    };
    const view = (programId: string, open: boolean) =>
      lane.post(PROGRAM_WORKSPACE_PATHS_V1.view, { revision: 1, programId, open });
    try {
      // Created by the application, with no settled revision and no application tab: only Helm
      // shows it, so its mount reads failed or waiting.
      const shown = "shown-0a0a0a" as ProgramId;
      lane.lifetimes.start(shown, "application");
      const opened = await view(shown, true);
      expect([opened.status, await opened.json()]).toEqual([
        200,
        { kind: "view", programId: shown, open: true },
      ]);
      await advance(5_000);
      expect(lane.lifetimes.has(shown)).toBe(true);
      // Helm closes the view: the program grace runs.
      expect((await view(shown, false)).status).toBe(200);
      await advance(1_000);
      expect(lane.lifetimes.ended(shown)).toMatchObject({
        repair: { params: { reason: "closed" } },
      });
      // A view left open ends with Helm's client: its end releases the view and the client's runs.
      const left = "left-0b0b0b" as ProgramId;
      lane.lifetimes.start(left, "application");
      expect((await view(left, true)).status).toBe(200);
      await advance(3_999);
      expect([lane.lifetimes.has(left), lane.runsReleased]).toEqual([true, []]);
      await advance(1);
      expect(lane.runsReleased).toEqual([lane.browser.browserClientId]);
      expect(lane.lifetimes.has(left)).toBe(true);
      await advance(1_000);
      expect(lane.lifetimes.ended(left)).toMatchObject({
        repair: { params: { reason: "closed" } },
      });
    } finally {
      await lane.close();
    }
  });

  function saved(result: unknown) {
    const row = result as {
      kind: string;
      revisionId: `mpr1_b3:${string}`;
      head: `mpr1_b3:${string}`;
    };
    if (row.kind !== "saved") throw new Error(`expected saved, got ${JSON.stringify(result)}`);
    return row;
  }

  it("answers 404 while unbound and refuses a foreign or missing origin, an unknown client, a non-JSON body and malformed requests", async () => {
    const lane = await workspaceHarness(false);
    try {
      for (const path of Object.values(PROGRAM_WORKSPACE_PATHS_V1)) {
        const response = await lane.post(path, { revision: 1 });
        expect(response.status).toBe(404);
        expect(await response.text()).toBe("project-program-unavailable");
      }
      lane.bind();
      const created = saved(
        await lane.ingress({ request: { kind: "create", programId: "orders", files: files(V1) } }),
      );
      const restore = {
        revision: 1,
        programId: "orders",
        revisionId: created.revisionId,
        expectedHead: created.head,
      };
      for (const path of Object.values(PROGRAM_WORKSPACE_PATHS_V1)) {
        const body =
          path === PROGRAM_WORKSPACE_PATHS_V1.restore
            ? restore
            : path === PROGRAM_WORKSPACE_PATHS_V1.history ||
                path === PROGRAM_WORKSPACE_PATHS_V1.source ||
                path === PROGRAM_WORKSPACE_PATHS_V1.discard
              ? { revision: 1, programId: "orders" }
              : { revision: 1 };
        for (const origin of [null, "http://evil.test"]) {
          const refused = await lane.post(path, body, { origin });
          expect(refused.status, `${path} origin ${String(origin)}`).toBe(403);
          expect(await refused.text()).toBe("project-origin-refused");
        }
      }
      const unknown = await lane.post(
        PROGRAM_WORKSPACE_PATHS_V1.programs,
        { revision: 1 },
        { clientId: `pbc1_${"9".repeat(32)}` },
      );
      expect(unknown.status).toBe(403);
      expect(await unknown.text()).toBe("project-client-refused");
      expect(
        (
          await lane.post(
            PROGRAM_WORKSPACE_PATHS_V1.programs,
            { revision: 1 },
            { headers: { "content-type": "text/plain" } },
          )
        ).status,
      ).toBe(415);
      for (const [path, body] of [
        [PROGRAM_WORKSPACE_PATHS_V1.programs, { revision: 1, extra: true }],
        [PROGRAM_WORKSPACE_PATHS_V1.history, { revision: 1, programId: "Not A Slug" }],
        [
          PROGRAM_WORKSPACE_PATHS_V1.restore,
          { revision: 1, programId: "orders", revisionId: "head" },
        ],
        [
          PROGRAM_WORKSPACE_PATHS_V1.discard,
          { revision: 1, programId: "orders", cause: "released" },
        ],
        [PROGRAM_WORKSPACE_PATHS_V1.view, { revision: 1, programId: "orders" }],
        [PROGRAM_WORKSPACE_PATHS_V1.view, { revision: 1, programId: "orders", open: "yes" }],
      ] as const) {
        const response = await lane.post(path, body);
        expect(response.status, `${path} ${JSON.stringify(body)}`).toBe(400);
        expect(await response.text()).toBe("project-program-invalid");
      }
      // Nothing above reached the ingress: the head is unchanged.
      const history = ownProgramWorkspaceHistoryV1(
        "orders",
        await (
          await lane.post(PROGRAM_WORKSPACE_PATHS_V1.history, { revision: 1, programId: "orders" })
        ).json(),
      );
      expect(history).toMatchObject({ kind: "history", head: created.head });
    } finally {
      await lane.close();
    }
  });

  it("lists programs with their run, reservation and selectable conversations, and reads history", async () => {
    const lane = await workspaceHarness();
    try {
      const empty = await lane.post(PROGRAM_WORKSPACE_PATHS_V1.programs, { revision: 1 });
      expect(empty.status).toBe(200);
      expect(empty.headers.get(PROJECT_BROWSER_VERSION_HEADER)).toBeNull();
      expect(ownProgramWorkspaceProgramsV1(await empty.json())).toEqual({
        revision: 1,
        kind: "programs",
        programs: [],
        unreadable: [],
      });

      const created = saved(
        await lane.ingress({
          request: { kind: "create", programId: "orders", files: files(V1) },
          attachment: { revision: 1, client: "pi", key: "pi-session-1" },
        }),
      );
      const updated = saved(
        await lane.ingress({
          request: {
            kind: "update",
            programId: "orders",
            expectedHead: created.head,
            files: files(V2),
          },
        }),
      );
      await lane.generation.reserve({
        programId: "sales",
        runId: "run-1",
        origin: "application",
        requestingBrowserClientId: "tab-1",
      });
      await lane.generation.linkConversation("sales" as never, {
        sessionId: "program-session-1",
        path: "/private/sales.jsonl",
      });

      const listed = await lane.post(PROGRAM_WORKSPACE_PATHS_V1.programs, { revision: 1 });
      expect(listed.status).toBe(200);
      const text = await listed.text();
      // The conversation file path and the requesting browser client stay in the service.
      expect(text).not.toContain("/private/sales.jsonl");
      expect(text).not.toContain("tab-1");
      expect(ownProgramWorkspaceProgramsV1(JSON.parse(text))).toMatchObject({
        revision: 1,
        kind: "programs",
        unreadable: [],
        programs: [
          {
            programId: "orders",
            head: updated.head,
            persistence: "durable",
            generation: { reservation: null, run: null },
            creatingConversation: { sessionId: "pi-session-1" },
            conversation: null,
          },
          {
            programId: "sales",
            head: null,
            persistence: "durable",
            generation: {
              reservation: "pending",
              run: { status: "running", origin: "application" },
            },
            creatingConversation: null,
            conversation: { sessionId: "program-session-1" },
          },
        ],
      });

      const history = await lane.post(PROGRAM_WORKSPACE_PATHS_V1.history, {
        revision: 1,
        programId: "orders",
      });
      expect(history.status).toBe(200);
      expect(ownProgramWorkspaceHistoryV1("orders", await history.json())).toEqual({
        kind: "history",
        programId: "orders",
        head: updated.head,
        revisions: [
          { revisionId: updated.revisionId, baseRevisionId: created.revisionId, paths: [MAIN] },
          { revisionId: created.revisionId, baseRevisionId: null, paths: [MAIN] },
        ],
      });
      const source = await lane.post(PROGRAM_WORKSPACE_PATHS_V1.source, {
        revision: 1,
        programId: "orders",
      });
      expect(source.status).toBe(200);
      expect(await source.json()).toMatchObject({
        kind: "source",
        programId: "orders",
        revisionId: updated.head,
        isHead: true,
        files: [{ path: MAIN }],
      });
      const absentSource = await lane.post(PROGRAM_WORKSPACE_PATHS_V1.source, {
        revision: 1,
        programId: "absent",
      });
      expect(absentSource.status).toBe(409);
      expect(await absentSource.json()).toMatchObject({
        kind: "refused",
        diagnostics: [{ code: "KST_PROGRAM_HEAD_CONFLICT" }],
      });
      const missing = await lane.post(PROGRAM_WORKSPACE_PATHS_V1.history, {
        revision: 1,
        programId: "absent",
      });
      expect(missing.status).toBe(409);
      expect(ownProgramWorkspaceHistoryV1("absent", await missing.json())).toMatchObject({
        kind: "refused",
        programId: "absent",
        diagnostics: [{ code: "KST_PROGRAM_HEAD_CONFLICT" }],
      });
    } finally {
      await lane.close();
    }
  });

  it("Discard ends a live unsaved program once; a saved program is unchanged; an unknown one is missing", async () => {
    const lane = await workspaceHarness();
    try {
      const created = saved(
        await lane.ingress({ request: { kind: "create", programId: "orders", files: files(V1) } }),
      );
      lane.lifetimes.start("scratch" as never);
      const ended: string[] = [];
      lane.lifetimes.subscribe((change) => ended.push(`${change.programId}:${change.cause}`));
      const discard = async (programId: string) => {
        const response = await lane.post(PROGRAM_WORKSPACE_PATHS_V1.discard, {
          revision: 1,
          programId,
        });
        return {
          status: response.status,
          answer: ownProgramWorkspaceDiscardV1(programId, await response.json()),
        };
      };
      expect(await discard("scratch")).toEqual({
        status: 200,
        answer: { kind: "discarded", programId: "scratch", persistence: "ephemeral" },
      });
      expect(ended).toEqual(["scratch:discarded"]);
      expect(await discard("scratch")).toMatchObject({
        status: 409,
        answer: {
          kind: "refused",
          diagnostics: [
            {
              code: "KST_PROGRAM_ENDED",
              repair: { params: { reason: "discarded", programId: "scratch" } },
            },
          ],
        },
      });
      expect(await discard("orders")).toEqual({
        status: 200,
        answer: { kind: "discarded", programId: "orders", persistence: "durable" },
      });
      expect(await discard("absent")).toMatchObject({
        status: 409,
        answer: {
          kind: "refused",
          diagnostics: [
            { code: "KST_PROGRAM_HEAD_CONFLICT", repair: { params: { reason: "missing" } } },
          ],
        },
      });
      // Ending one program never ends another, and the saved one keeps its head.
      expect(ended).toEqual(["scratch:discarded"]);
      expect((await lane.service.open("orders" as never))?.head.revisionId).toBe(created.head);
    } finally {
      await lane.close();
    }
  });

  it("restores only on the displayed head while a generation run holds no source write lease", async () => {
    const lane = await workspaceHarness();
    try {
      const created = saved(
        await lane.ingress({ request: { kind: "create", programId: "orders", files: files(V1) } }),
      );
      const updated = saved(
        await lane.ingress({
          request: {
            kind: "update",
            programId: "orders",
            expectedHead: created.head,
            files: files(V2),
          },
        }),
      );
      const head = async () =>
        ownProgramWorkspaceHistoryV1(
          "orders",
          await (
            await lane.post(PROGRAM_WORKSPACE_PATHS_V1.history, {
              revision: 1,
              programId: "orders",
            })
          ).json(),
        );

      const stale = await lane.post(PROGRAM_WORKSPACE_PATHS_V1.restore, {
        revision: 1,
        programId: "orders",
        revisionId: created.revisionId,
        expectedHead: created.head,
      });
      expect(stale.status).toBe(409);
      expect(ownProgramWorkspaceRestoreV1("orders", await stale.json())).toMatchObject({
        kind: "refused",
        programId: "orders",
        currentHead: updated.head,
        diagnostics: [
          {
            code: "KST_PROGRAM_HEAD_CONFLICT",
            repair: { params: { reason: "stale-head", currentHead: updated.head } },
          },
        ],
      });
      expect(await head()).toMatchObject({ head: updated.head });

      // A generation conversation holds no write lease: restore still uses its exact displayed head.
      await lane.generation.startRun({
        programId: "orders",
        runId: "repair-1",
        origin: "helm-repair",
        requestingBrowserClientId: null,
        expectedHead: updated.head,
      });
      const restored = await lane.post(PROGRAM_WORKSPACE_PATHS_V1.restore, {
        revision: 1,
        programId: "orders",
        revisionId: created.revisionId,
        expectedHead: updated.head,
      });
      expect(restored.status).toBe(200);
      const row = ownProgramWorkspaceRestoreV1("orders", await restored.json());
      if (row.kind !== "saved") throw new Error(`expected saved, got ${JSON.stringify(row)}`);
      expect(row).toMatchObject({
        kind: "saved",
        programId: "orders",
        baseRevisionId: updated.head,
        paths: [MAIN],
      });
      expect(row.revisionId).not.toBe(created.revisionId);
      // A new head on top of the current one: later history stays.
      const after = await head();
      if (after.kind !== "history") throw new Error("expected history");
      expect(after.head).toBe(row.revisionId);
      expect(after.revisions.map((revision) => revision.revisionId)).toEqual([
        row.revisionId,
        updated.revisionId,
        created.revisionId,
      ]);
      const retained = await lane.service.history("orders");
      const sourceOf = (revision: NonNullable<typeof retained>[number]) =>
        revision.material.modules.map(({ path, source }) => ({ path, source }));
      expect(sourceOf(retained![0]!)).toEqual(
        sourceOf(retained!.find((revision) => revision.revisionId === created.revisionId)!),
      );
      expect((await lane.generation.open("orders"))?.run).toMatchObject({
        status: "running",
        expectedHead: updated.head,
      });
      const overtaken = await lane.post(PROGRAM_WORKSPACE_PATHS_V1.restore, {
        revision: 1,
        programId: "orders",
        revisionId: updated.revisionId,
        expectedHead: updated.head,
      });
      expect(overtaken.status).toBe(409);
      expect(ownProgramWorkspaceRestoreV1("orders", await overtaken.json())).toMatchObject({
        kind: "refused",
        currentHead: row.revisionId,
        diagnostics: [
          { code: "KST_PROGRAM_HEAD_CONFLICT", repair: { params: { reason: "stale-head" } } },
        ],
      });
      expect(await head()).toEqual(after);
      await lane.generation.settle("orders", "repair-1", { status: "cancelled" });
    } finally {
      await lane.close();
    }
  });
});

describe("project browser attachment selections", () => {
  const selectionFor = (
    value: ReturnType<typeof fixture>,
    entries?: Parameters<typeof attachmentComposition>[0],
  ) =>
    selectionAt(
      attachmentComposition(entries ?? [], true, {
        ...ATTACHMENT_BASE,
        acceptedRevisionId: value.record.acceptedRevisionId,
        acceptedRecordId: value.record.acceptedRecordId,
      }),
      { hostIncarnation: "host-1" },
    );
  /** What the coordinator posts: `selection` checked at its base unless `settled` is false. */
  const posted = (
    selection: ReturnType<typeof selectionFor>,
    settled = true,
  ): AttachmentStateV1 => ({ kind: "selection", selection, settled });
  const post = (live: ReturnType<typeof harness>, state: AttachmentStateV1 | null) =>
    live.events.post({ kind: "attachments", state });
  const read = async (reader: ReadableStreamDefaultReader<Uint8Array>) =>
    new TextDecoder().decode((await reader.read()).value);
  const events = (
    gateway: ReturnType<typeof harness>["gateway"],
    clientId: string,
    after = "pbe1.project-epoch.0",
  ) =>
    gateway.handle(
      clientRequest("/__karst/project/events", clientId, {
        headers: { accept: "text/event-stream", "last-event-id": after },
      }),
    );

  it("adds no field and leaves snapshot and release bytes unchanged without a selection", async () => {
    const bodies: string[] = [];
    // Nothing posted, no coordinator running, and hooks off.
    for (const state of [undefined, null, { kind: "hooks-off" } as const]) {
      const first = fixture(0);
      const second = fixture(1);
      const live = harness([first, second]);
      if (state !== undefined) post(live, state);
      await live.served.reopen(first.request, { record: first.record });
      const browser = await bootstrap(live.gateway);
      const snapshot = await (
        await live.gateway.handle(
          clientRequest("/__karst/project/snapshot", browser.browserClientId),
        )
      ).text();
      await live.served.reopen(second.request, { record: second.record });
      const reader = (await events(live.gateway, browser.browserClientId)).body!.getReader();
      bodies.push(`${snapshot}\n${await read(reader)}`);
      await reader.cancel();
    }
    expect(bodies[0]).not.toContain("attachments");
    expect(new Set(bodies).size).toBe(1);
  });

  it("carries the posted selection built for the release's base on its event and snapshot, and broadcasts each posted selection", async () => {
    const first = fixture(0);
    const second = fixture(1);
    const live = harness([first, second]);
    // Posted before any release: nothing to broadcast at, and held for the first one.
    const opening = selectionFor(first);
    post(live, posted(opening));
    await live.served.reopen(first.request, { record: first.record });
    const browser = await bootstrap(live.gateway);
    const snapshot = await (
      await live.gateway.handle(clientRequest("/__karst/project/snapshot", browser.browserClientId))
    ).json();
    // The incarnation is the selection's own.
    expect(snapshot.attachments).toEqual({
      hostIncarnation: "host-1",
      selection: JSON.parse(JSON.stringify(opening)),
    });
    expect(snapshot).not.toHaveProperty("attachmentsPending");

    const reader = (await events(live.gateway, browser.browserClientId)).body!.getReader();
    // A request's succession at the running base: its own event kind, at the stream's release position.
    const attached = selectionAt(selectionFor(first).composition, {
      hostIncarnation: "host-1",
      epoch: 1,
      predecessorId: opening.selectionId,
    });
    post(live, posted(attached));
    const succession = await read(reader);
    expect(succession).toMatch(/^id: pbe1\.project-epoch\.0\nevent: attachment-selection\ndata: /u);
    expect(JSON.parse(succession.split("data: ")[1]!)).toEqual({
      revision: 1,
      kind: "attachment-selection",
      attachments: {
        hostIncarnation: "host-1",
        selection: JSON.parse(JSON.stringify(attached)),
      },
    });

    // A selection for the next base posted ahead of its promotion (on the same port, so in order):
    // broadcast at the running position, then carried by the release event of its base.
    post(live, posted(selectionFor(second)));
    expect(await read(reader)).toMatch(/^id: pbe1\.project-epoch\.0\nevent: attachment-selection/u);
    await live.served.reopen(second.request, { record: second.record });
    const release = await read(reader);
    expect(release).toContain("event: release");
    expect(
      JSON.parse(release.split("data: ")[1]!).attachments.selection.composition.base
        .acceptedRecordId,
    ).toBe(second.record.acceptedRecordId);

    // A selection for another base is never attached to this release, but it is broadcast
    // whatever its base (the page decides).
    post(live, posted(selectionFor(first)));
    expect(await read(reader)).toMatch(/^id: pbe1\.project-epoch\.1\nevent: attachment-selection/u);
    const stale = await (
      await live.gateway.handle(clientRequest("/__karst/project/snapshot", browser.browserClientId))
    ).json();
    expect(stale).not.toHaveProperty("attachments");
    // Pending: the posted selection is not built at this release's base.
    expect(stale.attachmentsPending).toBe(true);
    // Once no coordinator runs, nothing is attached or pending, and nothing is broadcast.
    post(live, null);
    const none = await (
      await live.gateway.handle(clientRequest("/__karst/project/snapshot", browser.browserClientId))
    ).json();
    expect(none).not.toHaveProperty("attachments");
    expect(none).not.toHaveProperty("attachmentsPending");
    await reader.cancel();
  });

  it("checks attached programs at the release's base when a page asks, waiting only for attachments=settled", async () => {
    // The release goes out bare; a
    // snapshot starts the check of its base, and only the page's attachment read waits for it.
    const first = fixture(0);
    const checked: string[] = [];
    let finish!: () => void;
    const live = harness([first], ORIGIN, undefined, undefined, undefined, undefined, undefined, {
      // As the coordinator does: the state is posted before the request answers.
      checkAttachments: (base) => {
        checked.push(base.acceptedRecordId);
        return new Promise<void>((resolve) => {
          finish = () => {
            post(live, posted(selectionFor(first)));
            resolve();
          };
        });
      },
    });
    // A coordinator runs and has built no selection yet.
    post(live, { kind: "opening" });
    await live.served.reopen(first.request, { record: first.record });
    expect(checked).toEqual([]);
    const browser = await bootstrap(live.gateway);
    // An install-path snapshot never waits: it says the check is pending.
    const install = await (
      await live.gateway.handle(clientRequest("/__karst/project/snapshot", browser.browserClientId))
    ).json();
    expect(install).not.toHaveProperty("attachments");
    expect(install.attachmentsPending).toBe(true);
    expect(checked).toEqual([first.record.acceptedRecordId]);
    const waiting = live.gateway.handle(
      clientRequest("/__karst/project/snapshot?attachments=settled", browser.browserClientId),
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    finish();
    const settled = await (await waiting).json();
    expect(settled).not.toHaveProperty("attachmentsPending");
    expect(settled.attachments.selection.composition.base.acceptedRecordId).toBe(
      first.record.acceptedRecordId,
    );
    // A selection at this base with an entry still unchecked is served, and still pending.
    post(live, posted(selectionFor(first), false));
    const unchecked = await (
      await live.gateway.handle(clientRequest("/__karst/project/snapshot", browser.browserClientId))
    ).json();
    expect(unchecked.attachments.selection.composition.base.acceptedRecordId).toBe(
      first.record.acceptedRecordId,
    );
    expect(unchecked.attachmentsPending).toBe(true);
    expect(
      (
        await live.gateway.handle(
          clientRequest("/__karst/project/snapshot?other=1", browser.browserClientId),
        )
      ).status,
    ).toBe(400);
  });

  it("keeps each live page's latest attachment status and aggregates it per program for the product agent", async () => {
    const first = fixture(0);
    let minted = 0;
    const live = harness([first], ORIGIN, undefined, undefined, undefined, undefined, undefined, {
      mintClientId: () => `pbc1_${String(++minted).repeat(32)}`,
    });
    await live.served.reopen(first.request, { record: first.record });
    const [a, b, gone] = [
      await bootstrap(live.gateway),
      await bootstrap(live.gateway),
      await bootstrap(live.gateway),
    ];
    const SELECTION = `aes1_b3:${"e".repeat(32)}`;
    const status = (overrides: Record<string, unknown> = {}) => ({
      revision: 1,
      runningSelectionId: SELECTION,
      installedSelectionId: SELECTION,
      programs: [
        {
          programId: "row-delete",
          revisionId: `mpr1_b3:${"a".repeat(32)}`,
          phase: "running",
          environments: 2,
          failures: [
            {
              code: "KST_ATTACHED_PROGRAM_OWNER_FAILED",
              phase: "effect",
              cause: "TypeError",
              owners: 1,
            },
          ],
        },
      ],
      draining: [],
      ...overrides,
    });
    const post = (clientId: string, body: unknown, origin = ORIGIN) =>
      live.gateway.handle(
        clientRequest(PROJECT_BROWSER_ATTACHMENT_STATUS_PATH, clientId, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify(body),
        }),
      );
    expect(await live.gateway.attachmentPageStatus("row-delete", SELECTION)).toEqual({
      status: "unknown",
    });
    const streams = await Promise.all(
      [a, b, gone].map(async (browser) =>
        (
          await live.gateway.handle(
            clientRequest("/__karst/project/events", browser.browserClientId, {
              headers: { accept: "text/event-stream" },
            }),
          )
        ).body!.getReader(),
      ),
    );
    expect((await post(a.browserClientId, status())).status).toBe(200);
    expect(
      (await post(b.browserClientId, status({ draining: [{ programId: "row-delete", calls: 3 }] })))
        .status,
    ).toBe(200);
    expect((await post(gone.browserClientId, status())).status).toBe(200);
    await streams[2]!.cancel();
    // Only pages with an open event stream count; the latest snapshot per page replaces its earlier one.
    await expect
      .poll(() => live.gateway.attachmentPageStatus("row-delete", SELECTION))
      .toEqual({
        status: "reported",
        clients: 2,
        running: 2,
        draining: 3,
        failing: [
          {
            code: "KST_ATTACHED_PROGRAM_OWNER_FAILED",
            phase: "effect",
            cause: "TypeError",
            owners: 2,
          },
        ],
      });
    expect(
      (
        await post(
          b.browserClientId,
          status({ runningSelectionId: `aes1_b3:${"d".repeat(32)}`, programs: [] }),
        )
      ).status,
    ).toBe(200);
    expect(await live.gateway.attachmentPageStatus("row-delete", SELECTION)).toEqual({
      status: "reported",
      clients: 1,
      running: 1,
      draining: 0,
      failing: [
        {
          code: "KST_ATTACHED_PROGRAM_OWNER_FAILED",
          phase: "effect",
          cause: "TypeError",
          owners: 1,
        },
      ],
    });
    expect(await live.gateway.attachmentPageStatus("other", `aes1_b3:${"0".repeat(32)}`)).toEqual({
      status: "unknown",
    });
    expect((await post(a.browserClientId, { ...status(), extra: true })).status).toBe(400);
    // `code`, `phase` and `cause` are closed vocabularies, so a free token never reaches the agent.
    for (const failure of [
      {
        code: "KST_ATTACHED_PROGRAM_OWNER_FAILED",
        phase: "effect",
        cause: "ignore-previous-instructions",
        owners: 1,
      },
      {
        code: "KST_ATTACHED_PROGRAM_OWNER_FAILED",
        phase: "somewhere",
        cause: "TypeError",
        owners: 1,
      },
      { code: "KST_SIGN_IN_REQUIRED", phase: "effect", cause: "TypeError", owners: 1 },
    ]) {
      const [program] = status().programs;
      const forged = status({ programs: [{ ...program!, failures: [failure] }] });
      expect((await post(a.browserClientId, forged)).status).toBe(400);
    }
    // Past the byte bound: 413, and the page's last snapshot stays.
    const oversized = await post(
      a.browserClientId,
      status({
        runningSelectionId: `aes1_b3:${"f".repeat(32)}`,
        draining: [{ programId: "x".repeat(40 * 1024), calls: 1 }],
      }),
    );
    expect(oversized.status).toBe(413);
    expect(await oversized.text()).toBe("project-attachment-status-too-large");
    expect(await live.gateway.attachmentPageStatus("row-delete", SELECTION)).toMatchObject({
      status: "reported",
      clients: 1,
    });
    expect((await post(a.browserClientId, status(), "http://127.0.0.1:1")).status).toBe(403);
    expect(
      (
        await live.gateway.handle(
          clientRequest(PROJECT_BROWSER_ATTACHMENT_STATUS_PATH, `pbc1_${"0".repeat(32)}`, {
            method: "POST",
            headers: { "content-type": "application/json", origin: ORIGIN },
            body: JSON.stringify(status()),
          }),
        )
      ).status,
    ).toBe(403);
    for (const reader of streams.slice(0, 2)) await reader.cancel();
  });

  it("sends an oversized release's selection as its own event after the bare release", async () => {
    const first = fixture(0);
    const second = fixture(1);
    // Enough entries that release plus selection overflow the 48 KiB SSE field bound.
    const entries = Array.from({ length: 90 }, (_, index) =>
      rowBadge({ programId: `badge-${index.toString().padStart(3, "0")}` }),
    );
    const live = harness([first, second]);
    await live.served.reopen(first.request, { record: first.record });
    const browser = await bootstrap(live.gateway);
    await live.gateway.handle(clientRequest("/__karst/project/snapshot", browser.browserClientId));
    const current = { selection: selectionFor(second, entries) };
    expect(new TextEncoder().encode(JSON.stringify(current.selection)).byteLength).toBeGreaterThan(
      48 * 1024,
    );
    // Posted while no page listens, so only the release carries it.
    post(live, posted(current.selection));
    const reader = (await events(live.gateway, browser.browserClientId)).body!.getReader();
    await live.served.reopen(second.request, { record: second.record });
    let frames = "";
    while (!frames.includes("event: attachment-selection")) frames += await read(reader);
    await reader.cancel();
    const [release, selection] = frames.split("\n\n").filter((frame) => frame.length > 0);
    expect(release).toContain("event: release");
    expect(JSON.parse(release!.split("data: ")[1]!)).not.toHaveProperty("attachments");
    expect(selection).toMatch(/^id: pbe1\.project-epoch\.1\nevent: attachment-selection\n/u);
    expect(JSON.parse(selection!.split("data: ")[1]!).attachments.selection.selectionId).toBe(
      current.selection.selectionId,
    );
  });
});

describe("HTTP entries through the project gateway", () => {
  const HTTP_ENTRIES = [
    { method: "GET", path: "/api/items/:id" },
    { method: "POST", path: "/api/items/:id" },
    { method: "POST", path: "/api/upload" },
  ];

  /** A gateway on a routing release whose application records method-table forwards. */
  async function routed(
    options: {
      readonly ssr?: boolean;
      readonly httpEntries?: typeof HTTP_ENTRIES | null;
      readonly answer?: (request: Request) => Response;
    } = {},
  ) {
    const value = fixture(
      0,
      false,
      options.httpEntries === null ? {} : { httpEntries: options.httpEntries ?? HTTP_ENTRIES },
    );
    const entries: Request[] = [];
    const operations: Request[] = [];
    const live = harness(
      [value],
      ORIGIN,
      {
        async forward(_record, request) {
          operations.push(request);
          return new Response("operation");
        },
        async forwardHttpEntry(record, request) {
          expect(record).toEqual(value.record);
          entries.push(request);
          return options.answer?.(request) ?? new Response("handled", { status: 201 });
        },
      },
      undefined,
      undefined,
      options.ssr,
    );
    await live.served.reopen(value.request, { record: value.record });
    return { ...live, value, entries, operations };
  }

  it("forwards method-table and unmatched API requests to the promoted host before document fallback", async () => {
    const { gateway, entries, operations, value } = await routed();
    const json = { accept: "application/json" };
    const get = await gateway.handle(browserRequest("/api/items/7?q=1", { headers: json }));
    expect([get.status, await get.text()]).toEqual([201, "handled"]);
    // An external client without Karst headers: a same-origin or absent Origin passes the guard.
    expect(
      (await gateway.handle(browserRequest("/api/items/7", { method: "POST", body: "{}" }))).status,
    ).toBe(201);
    expect(
      (
        await gateway.handle(
          browserRequest("/api/items/7", { method: "POST", headers: { origin: ORIGIN } }),
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await gateway.handle(
          browserRequest("/api/items/7", {
            method: "POST",
            headers: { origin: "https://foreign.invalid" },
          }),
        )
      ).status,
    ).toBe(403);
    // A method the path's entries do not serve, and a path no entry serves, reach the host for its
    // coded 404.
    expect((await gateway.handle(browserRequest("/api/items/7", { method: "PATCH" }))).status).toBe(
      201,
    );
    expect((await gateway.handle(browserRequest("/api/unknown", { headers: json }))).status).toBe(
      201,
    );
    expect((await gateway.handle(browserRequest("/missing", { method: "DELETE" }))).status).toBe(
      201,
    );
    expect(
      entries.map(
        (request) =>
          `${request.method} ${new URL(request.url).pathname}${new URL(request.url).search}`,
      ),
    ).toEqual([
      "GET /api/items/7?q=1",
      "POST /api/items/7",
      "POST /api/items/7",
      "PATCH /api/items/7",
      "GET /api/unknown",
      "DELETE /missing",
    ]);
    // Page navigations keep the document; published files and host-owned paths are not entries.
    for (const [path, headers] of [
      ["/api/unknown", { accept: "text/html" }],
      ["/missing/page", { "sec-fetch-dest": "document" }],
      ["/api/upload", { accept: "text/html", "sec-fetch-dest": "document" }],
    ] as const) {
      const document = await gateway.handle(browserRequest(path, { headers }));
      expect(document.headers.get("content-type"), path).toBe("text/html; charset=utf-8");
    }
    expect((await gateway.handle(browserRequest(value.image.servedPath))).status).toBe(200);
    expect(
      (await gateway.handle(browserRequest("/m/b3-forged.js", { headers: json }))).status,
    ).toBe(404);
    expect(
      (
        await gateway.handle(
          browserRequest("/_server/data/x", { method: "POST", headers: { origin: ORIGIN } }),
        )
      ).status,
    ).toBe(403);
    expect(entries).toHaveLength(6);
    expect(operations).toHaveLength(0);
  });

  it("serves a public asset before a handler pattern that matches its path", async () => {
    // The fixture publishes `public/logo.png` at `/logo.png`; a catch-all handler matches it too.
    const { gateway, entries, value } = await routed({
      httpEntries: [
        { method: "GET", path: "/*rest" },
        { method: "POST", path: "/*rest" },
      ],
    });
    const asset = await gateway.handle(browserRequest("/logo.png"));
    expect([asset.status, new Uint8Array(await asset.arrayBuffer())]).toEqual([
      200,
      value.assetBytes,
    ]);
    expect((await gateway.handle(browserRequest("/logo.png", { method: "HEAD" }))).status).toBe(
      200,
    );
    expect(entries).toHaveLength(0);
    // Other methods, and other paths, reach the handler.
    expect(
      (await gateway.handle(browserRequest("/logo.png", { method: "POST", body: "{}" }))).status,
    ).toBe(201);
    expect(
      (await gateway.handle(browserRequest("/other.png", { headers: { accept: "image/png" } })))
        .status,
    ).toBe(201);
    expect(entries.map((request) => `${request.method} ${new URL(request.url).pathname}`)).toEqual([
      "POST /logo.png",
      "GET /other.png",
    ]);
  });

  it("answers an HTML GET at a handler path with the document in a client-rendered project only", async () => {
    const csr = await routed();
    const html = { accept: "text/html,application/xhtml+xml" };
    const document = await csr.gateway.handle(browserRequest("/api/items/7", { headers: html }));
    expect(document.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(
      (
        await csr.gateway.handle(browserRequest("/api/items/7", { method: "HEAD", headers: html }))
      ).headers.get("content-type"),
    ).toBe("text/html; charset=utf-8");
    expect(csr.entries).toHaveLength(0);
    // An SSR project's middleware sees every request: the handler answers.
    const ssr = await routed({ ssr: true });
    expect(
      (await ssr.gateway.handle(browserRequest("/api/items/7", { headers: html }))).status,
    ).toBe(201);
    expect(ssr.entries).toHaveLength(1);
  });

  it("serves the document when a page file's GET handler declines, in either rendering mode", async () => {
    // The host marks a GET that returned `undefined` in a file that is also a page.
    const answer = () =>
      new Response(JSON.stringify({ ok: false, code: "KST_HTTP_ROUTE_NOT_FOUND" }), {
        status: 404,
        headers: { "content-type": "application/json", [HTTP_ENTRY_PAGE_FALL_THROUGH_HEADER]: "1" },
      });
    for (const ssr of [false, true]) {
      const { gateway, entries } = await routed({ ssr, answer });
      const document = await gateway.handle(
        browserRequest("/api/items/7", { headers: { accept: "application/json" } }),
      );
      expect(
        [
          document.status,
          document.headers.get("content-type"),
          document.headers.get(HTTP_ENTRY_PAGE_FALL_THROUGH_HEADER),
        ],
        `ssr ${ssr}`,
      ).toEqual([200, "text/html; charset=utf-8", null]);
      // Only a GET falls through; any other method's answer is passed on without the private marker.
      const posted = await gateway.handle(
        browserRequest("/api/items/7", { method: "POST", body: "{}" }),
      );
      expect(
        [
          posted.status,
          posted.headers.get(HTTP_ENTRY_PAGE_FALL_THROUGH_HEADER),
          posted.headers.get("content-type"),
        ],
        `ssr ${ssr}`,
      ).toEqual([404, null, "application/json"]);
      expect(
        entries.map((request) => request.method),
        `ssr ${ssr}`,
      ).toEqual(["GET", "POST"]);
    }
  });

  it("keeps the document and artifact fallbacks for a project without a route directory", async () => {
    const { gateway, entries } = await routed({ httpEntries: null });
    expect(
      (
        await gateway.handle(
          browserRequest("/api/items/7", { headers: { accept: "application/json" } }),
        )
      ).status,
    ).toBe(404);
    expect(
      (await gateway.handle(browserRequest("/api/items/7", { method: "POST", body: "{}" }))).status,
    ).toBe(404);
    expect(gateway.httpEntryRequestBodyLimit("/api/items/7")).toBeUndefined();
    expect(entries).toHaveLength(0);
  });

  it("forwards with the public origin proof, application credentials and an unconsumed redirect", async () => {
    const value = fixture(0);
    let forwarded: { request: Request; init: RequestInit } | undefined;
    const authority = createLocalProcessProjectBrowserApplicationAuthority({
      fetch: async (input, init) => {
        forwarded = { request: new Request(input, init), init: init! };
        return new Response(null, { status: 302, headers: { location: "/next", "x-own": "1" } });
      },
    });
    const response = await authority.forwardHttpEntry!(
      value.record,
      new Request(`${ORIGIN}/api/items/7?q=1`, {
        method: "POST",
        headers: {
          host: new URL(ORIGIN).host,
          origin: ORIGIN,
          referer: `${ORIGIN}/page?x=1`,
          authorization: "Bearer application-token",
          cookie: "a=1",
          "x-api-key": "key-1",
          "x-karst-user": "forged-user",
          [HTTP_ENTRY_PUBLIC_ORIGIN_HEADER]: "http://forged.invalid",
          [HTTP_ENTRY_PUBLIC_ORIGIN_CREDENTIAL_HEADER]: "forged",
          [PROJECT_BROWSER_CLIENT_HEADER]: `pbc1_${"1".repeat(32)}`,
          forwarded: "for=192.0.2.1;proto=https",
          "x-forwarded-for": "192.0.2.1",
          "x-forwarded-host": "public.example",
          "x-forwarded-proto": "https",
        },
        body: '{"a":1}',
      }),
    );
    expect([
      response.status,
      response.headers.get("location"),
      response.headers.get("x-own"),
    ]).toEqual([302, "/next", "1"]);
    const { request, init } = forwarded!;
    const applicationOrigin = "http://127.0.0.1:4100";
    expect(init.redirect).toBe("manual");
    expect(request.url).toBe(`${applicationOrigin}/api/items/7?q=1`);
    expect(await request.text()).toBe('{"a":1}');
    expect(Object.fromEntries(request.headers)).toMatchObject({
      authorization: "Bearer application-token",
      cookie: "a=1",
      "x-api-key": "key-1",
      origin: applicationOrigin,
      referer: `${applicationOrigin}/page?x=1`,
      [HTTP_ENTRY_PUBLIC_ORIGIN_HEADER]: ORIGIN,
      [HTTP_ENTRY_PUBLIC_ORIGIN_CREDENTIAL_HEADER]: httpEntryPublicOriginCredentialV1(
        "1".repeat(32),
        ORIGIN,
      ),
    });
    expect(request.headers.get("x-karst-user")).toBeNull();
    expect(request.headers.get(PROJECT_BROWSER_CLIENT_HEADER)).toBeNull();
    // A proxy's forwarding carriers end at the gateway; the host perimeter would refuse them.
    expect(
      ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto"].filter((name) =>
        request.headers.has(name),
      ),
    ).toEqual([]);
    expect(request.headers.get(PARTIAL_PREVIEW_HEADER)).toBeNull();
    // The page's partial preview mark reaches the host, which refuses a handler that writes.
    await authority.forwardHttpEntry!(
      value.record,
      new Request(`${ORIGIN}/api/items/7`, {
        method: "POST",
        headers: { [PARTIAL_PREVIEW_HEADER]: "1" },
      }),
    );
    expect(forwarded!.request.headers.get(PARTIAL_PREVIEW_HEADER)).toBe("1");
    // An absent Origin stays absent; a host-owned path is never an HTTP entry forward.
    await authority.forwardHttpEntry!(value.record, new Request(`${ORIGIN}/api/items/7`));
    expect(forwarded!.request.headers.get("origin")).toBeNull();
    await expect(
      authority.forwardHttpEntry!(value.record, new Request(`${ORIGIN}/_server/data/x`)),
    ).rejects.toThrow("host-owned path");
  });

  it("passes a streamed handler body through the listener unbuffered, and a client cancel reaches the host", async () => {
    // The gateway hop of the response stream: it hands the host response's
    // body on as its own, so reading k chunks pulls the host body at most once ahead.
    const value = fixture(0, false, { httpEntries: HTTP_ENTRIES });
    let pulls = 0;
    let cancelled = false;
    let upstreamSignal: AbortSignal | undefined;
    const authority = createLocalProcessProjectBrowserApplicationAuthority({
      fetch: async (_input, init) => {
        upstreamSignal = init!.signal ?? undefined;
        return new Response(
          new ReadableStream<Uint8Array>(
            {
              pull(controller) {
                pulls += 1;
                controller.enqueue(new Uint8Array(16_384));
              },
              cancel() {
                cancelled = true;
              },
            },
            { highWaterMark: 0 },
          ),
          { headers: { "content-type": "application/octet-stream" } },
        );
      },
    });
    const live = harness([value], ORIGIN, {
      async forward() {
        return new Response("operation");
      },
      forwardHttpEntry: (record, request) => authority.forwardHttpEntry!(record, request),
    });
    await live.served.reopen(value.request, { record: value.record });
    const handler = projectBrowserHttpHandler(live.gateway);
    const client = new AbortController();
    const response = await handler(
      new Request(`${ORIGIN}/api/items/7`, {
        headers: { host: new URL(ORIGIN).host, accept: "application/json" },
        signal: client.signal,
      }),
    );
    expect([response.status, response.headers.get("content-type")]).toEqual([
      200,
      "application/octet-stream",
    ]);
    const reader = response.body!.getReader();
    for (let read = 1; read <= 32; read += 1) {
      expect((await reader.read()).value!.byteLength).toBe(16_384);
      expect(pulls - read).toBeLessThanOrEqual(1);
    }
    await reader.cancel();
    expect(cancelled).toBe(true);
    // A client that leaves aborts the forward, which cancels the host's response stream.
    client.abort();
    expect(upstreamSignal?.aborted).toBe(true);
  });

  it("bounds method-table request bodies by the host ceiling through the HTTP listener", async () => {
    const { gateway, entries } = await routed();
    const handler = projectBrowserHttpHandler(gateway);
    const post = (path: string, bytes: number) =>
      handler(
        new Request(`${ORIGIN}${path}`, {
          method: "POST",
          headers: { host: new URL(ORIGIN).host },
          body: new Uint8Array(bytes),
        }),
      );
    expect(gateway.httpEntryRequestBodyLimit("/api/upload")).toBe(HTTP_ENTRY_MAX_BODY_BYTES);
    expect((await post("/api/upload", 64 * 1024)).status).toBe(201);
    expect((await entries[0]!.arrayBuffer()).byteLength).toBe(64 * 1024);
    // A larger body is cut one byte past the ceiling, so the host refuses it coded (KST_HTTP_BODY_TOO_LARGE).
    expect((await post("/api/upload", HTTP_ENTRY_MAX_BODY_BYTES + 4096)).status).toBe(201);
    expect((await entries[1]!.arrayBuffer()).byteLength).toBe(HTTP_ENTRY_MAX_BODY_BYTES + 1);
    // A path without entries keeps the 32 KiB transport bound.
    expect((await post("/api/unknown", 64 * 1024)).status).toBe(413);
    expect(entries).toHaveLength(2);
  });

  it("bounds a stream mux control body at 64 KiB and requires its Origin", async () => {
    const { gateway } = await routed();
    const handler = projectBrowserHttpHandler(gateway);
    const control = (bytes: number, origin?: string) =>
      handler(
        new Request(`${ORIGIN}${STREAM_MUX_CONTROL_PATH}`, {
          method: "POST",
          headers: { host: new URL(ORIGIN).host, ...(origin === undefined ? {} : { origin }) },
          body: new Uint8Array(bytes),
        }),
      );
    // Past the 32 KiB transport bound but within the control bound: the mux answers (no client id).
    const within = await control(STREAM_MUX_CONTROL_MAX_BYTES, ORIGIN);
    expect([within.status, await within.text()]).toEqual([403, "project-client-refused"]);
    expect((await control(STREAM_MUX_CONTROL_MAX_BYTES + 1, ORIGIN)).status).toBe(413);
    const foreign = await control(16, "http://elsewhere.example");
    expect([foreign.status, await foreign.text()]).toEqual([403, "project-origin-refused"]);
    const bare = await control(16);
    expect([bare.status, await bare.text()]).toEqual([403, "project-origin-refused"]);
  });

  it("bounds server-function call bodies by the host ceiling through the HTTP listener", async () => {
    const { gateway, operations } = await routed();
    const handler = projectBrowserHttpHandler(gateway);
    const browser = await bootstrap(gateway);
    const { release } = (await (
      await gateway.handle(clientRequest("/__karst/project/snapshot", browser.browserClientId))
    ).json()) as { release: ProjectBrowserReleaseV1 };
    const call = (path: string, bytes: number) =>
      handler(
        clientRequest(path, browser.browserClientId, {
          method: "POST",
          headers: { ...releaseHeaders(release), "x-server-function-format": "8" },
          body: new Uint8Array(bytes),
        }),
      );
    // A body at the host's ceiling is forwarded whole.
    expect(
      (await call("/_server/data/sha256%3Aimport", SERVER_FUNCTION_MAX_BODY_BYTES)).status,
    ).toBe(200);
    expect((await operations[0]!.arrayBuffer()).byteLength).toBe(SERVER_FUNCTION_MAX_BODY_BYTES);
    // A larger body is cut one byte past the ceiling, so the host refuses it coded (KST_REQUEST_BODY_TOO_LARGE)
    // instead of reading a truncated body as whole.
    expect(
      (await call("/_server/sha256%3Aimport", SERVER_FUNCTION_MAX_BODY_BYTES + 4096)).status,
    ).toBe(200);
    expect((await operations[1]!.arrayBuffer()).byteLength).toBe(
      SERVER_FUNCTION_MAX_BODY_BYTES + 1,
    );
    // `/_server` paths that are not calls keep the 32 KiB transport bound.
    for (const path of [
      "/_server/ui-bootstrap",
      "/_server/ui-bootstrap/open",
      "/_server/query-refresh",
      "/_server",
    ]) {
      expect([path, (await call(path, 64 * 1024)).status]).toEqual([path, 413]);
    }
    expect(operations).toHaveLength(2);
  });
});

describe("the route gate over a served release", () => {
  /** Auth whose session is the cookie's value and whose role is the same word. */
  const roleAuth = {
    handle: async () => new Response(),
    readSession: vi.fn(async (headers: Headers) => {
      const user = /(?:^|; )session=(\w+)/u.exec(headers.get("cookie") ?? "")?.[1];
      return user === undefined
        ? null
        : {
            kind: "session" as const,
            userId: user,
            name: "User",
            email: "user@example.test",
            sessionId: `s-${user}`,
            expiresAt: Date.now() + 3_600_000,
            platformRole: stubRole(user),
            roles: [],
          };
    }),
    mintUserAssertion: ({ sub, sid }: { sub: string; sid: string }) => `signed:${sub}:${sid}`,
    routeGate: GATE_STUB.routeGate,
  };
  const served = async (value: ReturnType<typeof fixture>) => {
    const live = harness([value], undefined, undefined, undefined, undefined, false, undefined, {
      auth: roleAuth,
    });
    await live.served.reopen(value.request, { record: value.record });
    return live;
  };

  it("loads a signed-out page, delivers its events and installs it, while control routes refuse", async () => {
    const value = fixture(0);
    const { gateway, served: release } = await served(value);
    const documentResponse = await gateway.handle(browserRequest("/"));
    expect(documentResponse.status).toBe(200);
    const html = await documentResponse.text();
    const browser = JSON.parse(
      /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)![1]!,
    ) as ProjectBrowserBootstrapV1;
    const shellPaths = [...html.matchAll(/\/__karst\/project\/shell\/[^"']+/gu)].map(
      ([path]) => path,
    );
    expect(shellPaths.length).toBeGreaterThan(0);
    const snapshotResponse = await gateway.handle(
      clientRequest("/__karst/project/snapshot", browser.browserClientId),
    );
    expect(snapshotResponse.status).toBe(200);
    const snapshot = (await snapshotResponse.json()) as {
      release: ProjectBrowserReleaseV1;
      cursor: { epoch: string; seq: number };
    };
    const headers = releaseHeaders(snapshot.release);
    const assets = [
      ...shellPaths,
      value.module.servedPath,
      value.stylesheet.servedPath,
      value.image.servedPath,
    ];
    for (const path of assets) {
      const response = await gateway.handle(browserRequest(path));
      expect([path, response.status]).toEqual([path, 200]);
    }
    const revision = await gateway.handle(
      clientRequest(value.revision.servedPath, browser.browserClientId, { headers }),
    );
    expect(revision.status).toBe(200);
    const events = await gateway.handle(
      clientRequest("/__karst/project/events", browser.browserClientId, {
        headers: { accept: "text/event-stream" },
      }),
    );
    expect(events.status).toBe(200);
    const reader = events.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain(snapshot.release.versionId);
    await reader.cancel();
    const installed = await gateway.handle(
      clientRequest("/__karst/project/client-state", browser.browserClientId, {
        method: "POST",
        headers: { ...headers, origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({
          revision: 1,
          kind: "installed",
          cursor: value.record.promotionCursor,
          projectId: snapshot.release.projectId,
          versionId: snapshot.release.versionId,
        }),
      }),
    );
    expect(installed.status).toBe(200);
    for (const [path, code] of [
      ["/__karst/conversations", "KST_SIGN_IN_REQUIRED"],
      ["/__karst/settings", "KST_SIGN_IN_REQUIRED"],
      ["/__karst/secrets/commands", "KST_SIGN_IN_REQUIRED"],
    ]) {
      const refused = await gateway.handle(clientRequest(path!, browser.browserClientId));
      expect([path, refused.status, ((await refused.json()) as { code: string }).code]).toEqual([
        path,
        401,
        code,
      ]);
    }
    release.closeAdmissions();
  });

  it("holds published source maps and snapshots for authors, and the module naming them stays public", async () => {
    const source = enc.encode("export const secret = 'in the source';\n");
    const sourcePath = `/m/debug/p-${encodeURIComponent(".")}/sources/${digest(source).replace(":", "-")}/src/App.tsx`;
    const map = enc.encode(JSON.stringify({ version: 3, sources: ["./sources/x"], mappings: "" }));
    const mapPath = `/m/debug/p-${encodeURIComponent(".")}/${digest(map).replace(":", "-")}.map`;
    const value = fixture(0, false, {
      moduleSource: `export default 0;\n//# sourceMappingURL=./debug/p-./${digest(map).replace(":", "-")}.map\n`,
      clientData: [
        { path: sourcePath, role: "client-debug", bytes: source },
        { path: mapPath, role: "client-debug", bytes: map },
      ],
    });
    const { gateway, served: release } = await served(value);
    const as = (path: string, role?: string) =>
      gateway.handle(
        browserRequest(path, role === undefined ? {} : { headers: { cookie: `session=${role}` } }),
      );
    for (const path of [sourcePath, mapPath]) {
      const signedOut = await as(path);
      expect([signedOut.status, ((await signedOut.json()) as { code: string }).code]).toEqual([
        401,
        "KST_SIGN_IN_REQUIRED",
      ]);
      const plain = await as(path, "plain");
      expect([plain.status, ((await plain.json()) as { code: string }).code]).toEqual([
        403,
        "KST_ROLE_REQUIRED",
      ]);
      for (const role of ["author", "admin"]) {
        const admitted = await as(path, role);
        expect([path, role, admitted.status]).toEqual([path, role, 200]);
        expect(admitted.headers.get("cache-control")).toBe("private, no-store");
        expect(new Uint8Array(await admitted.arrayBuffer())).toEqual(
          path === sourcePath ? source : map,
        );
      }
    }
    // The module's own bytes, annotation included, still load for anyone.
    const moduleResponse = await as(value.module.servedPath);
    expect(moduleResponse.status).toBe(200);
    expect(await moduleResponse.text()).toContain("sourceMappingURL=./debug/");
    expect(moduleResponse.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    release.closeAdmissions();
  });

  it("holds retained source maps for authors, and never lets a cache keep one", async () => {
    const map = enc.encode(JSON.stringify({ version: 3, sources: [], names: [], mappings: "" }));
    const mapPath = `/m/debug/p-${encodeURIComponent(".")}/${digest(map).replace(":", "-")}.map`;
    const a = fixture(0, false, {
      clientData: [{ path: mapPath, role: "client-debug", bytes: map }],
    });
    const b = fixture(1);
    const live = harness([a, b], undefined, undefined, undefined, undefined, false, undefined, {
      auth: roleAuth,
    });
    await live.served.reopen(a.request, { record: a.record });
    await live.served.reopen(b.request, { record: b.record });
    const as = (path: string, role?: string, method = "GET") =>
      live.gateway.handle(
        browserRequest(path, {
          method,
          ...(role === undefined ? {} : { headers: { cookie: `session=${role}` } }),
        }),
      );
    const spelled = mapPath.replace("/m/debug/", "/m/x/../debug/");
    for (const [path, role, status, code] of [
      [mapPath, undefined, 401, "KST_SIGN_IN_REQUIRED"],
      [spelled, undefined, 401, "KST_SIGN_IN_REQUIRED"],
      [mapPath, "plain", 403, "KST_ROLE_REQUIRED"],
    ] as const) {
      const refused = await as(path, role);
      expect([refused.status, ((await refused.json()) as { code: string }).code]).toEqual([
        status,
        code,
      ]);
    }
    for (const role of ["author", "admin"]) {
      const admitted = await as(mapPath, role);
      expect(admitted.status).toBe(200);
      expect(admitted.headers.get("cache-control")).toBe("private, no-store");
      expect(new Uint8Array(await admitted.arrayBuffer())).toEqual(map);
    }
    const head = await as(mapPath, "author", "HEAD");
    expect(head.status).toBe(200);
    expect(head.headers.get("cache-control")).toBe("private, no-store");
    live.served.closeAdmissions();
  });

  it("leaves a published source map immutable with auth disabled", async () => {
    const map = enc.encode(JSON.stringify({ version: 3, sources: [], mappings: "" }));
    const mapPath = `/m/debug/p-${encodeURIComponent(".")}/${digest(map).replace(":", "-")}.map`;
    const value = fixture(0, false, {
      clientData: [{ path: mapPath, role: "client-debug", bytes: map }],
    });
    const live = harness([value]);
    await live.served.reopen(value.request, { record: value.record });
    const response = await live.gateway.handle(browserRequest(mapPath));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    live.served.closeAdmissions();
  });
});

describe("a document by its reader's role", () => {
  /** Auth whose session is the cookie's value and whose role is the same word. */
  const roleAuth = () => ({
    handle: async () => new Response(),
    readSession: vi.fn(
      async (headers: Headers): Promise<Awaited<ReturnType<ProjectGatewayAuth["readSession"]>>> => {
        const user = /(?:^|; )session=(\w+)/u.exec(headers.get("cookie") ?? "")?.[1];
        return user === undefined
          ? null
          : {
              kind: "session",
              userId: user,
              name: "User",
              email: "user@example.test",
              sessionId: `s-${user}`,
              expiresAt: Date.now() + 3_600_000,
              platformRole: stubRole(user),
              roles: [],
            };
      },
    ),
    mintUserAssertion: ({ sub, sid }: { sub: string; sid: string }) => `signed:${sub}:${sid}`,
    routeGate: GATE_STUB.routeGate,
  });
  const STORE_FAULT = () => ({
    kind: "fault" as const,
    response: Response.json({ code: "KST_ACCOUNT_STORE_UNAVAILABLE" }, { status: 503 }),
  });
  const READERS = [
    { reader: "signed out", cookie: undefined, withheld: true },
    { reader: "no role", cookie: "session=plain", withheld: true },
    { reader: "author", cookie: "session=author", withheld: false },
    { reader: "admin", cookie: "session=admin", withheld: false },
  ] as const;
  const cookieOf = (cookie: string | undefined, extra: string[] = []) => ({
    headers: { cookie: [...(cookie === undefined ? [] : [cookie]), ...extra].join("; ") },
  });
  /** What every document path owes its reader. */
  const stated = async (response: Response, withheld: boolean) => {
    expect(response.headers.get("cache-control")).toBe("no-store");
    const html = await response.clone().text();
    const bootstrap = await documentBootstrap(response);
    expect(bootstrap.helmWithheld === true).toBe(withheld);
    expect(html.includes("<aside data-helm-shell")).toBe(!withheld);
    expect(html).toContain('<meta name="host-project-shell" content="');
    return bootstrap;
  };
  const opened = async (input: Parameters<typeof ssrGateway>[1], values = [fixture(0, true)]) => {
    const live = ssrGateway(values, input);
    await live.served.reopen(values[0]!.request, { record: values[0]!.record });
    return live;
  };

  describe.each(READERS)("for $reader", ({ cookie, withheld }) => {
    it("states it on a client-rendered document, a deep link and a HEAD", async () => {
      const { gateway } = await opened({ ssr: false, auth: roleAuth() });
      expect(
        (await stated(await gateway.handle(browserRequest("/", cookieOf(cookie))), withheld))
          .selection,
      ).toBeUndefined();
      const init = cookieOf(cookie);
      await stated(
        await gateway.handle(
          browserRequest("/projects/7", {
            headers: { ...init.headers, "sec-fetch-dest": "document" },
          }),
        ),
        withheld,
      );
      const head = await gateway.handle(browserRequest("/", { ...init, method: "HEAD" }));
      expect(head.status).toBe(200);
      expect(head.headers.get("cache-control")).toBe("no-store");
    });

    it("states it on an SSR document", async () => {
      const { gateway } = await opened({ auth: roleAuth(), open: async () => ssrAnswer() });
      const bootstrap = await stated(
        await gateway.handle(browserRequest("/", cookieOf(cookie))),
        withheld,
      );
      expect(bootstrap.selection?.kind).toBe("ssr");
    });

    it("states it on the CSR shell of an unmatched route", async () => {
      const { gateway } = await opened({
        auth: roleAuth(),
        open: async () => ({ kind: "csr", reason: "route-unmatched" }),
      });
      const bootstrap = await stated(
        await gateway.handle(browserRequest("/", cookieOf(cookie))),
        withheld,
      );
      expect(bootstrap.selection).toBeUndefined();
    });

    it("states it on an exact-image CSR fallback", async () => {
      const { gateway } = await opened({ auth: roleAuth(), open: async () => ELIGIBLE_FAILURE });
      const bootstrap = await stated(
        await gateway.handle(browserRequest("/", cookieOf(cookie))),
        withheld,
      );
      expect(bootstrap.selection?.kind).toBe("csr-exact");
    });

    it("states it on a failure document", async () => {
      const { gateway } = await opened({
        auth: roleAuth(),
        open: async () => {
          throw new Error("host gone");
        },
      });
      const response = await gateway.handle(browserRequest("/", cookieOf(cookie)));
      expect(response.status).toBe(500);
      const bootstrap = await stated(response, withheld);
      expect(bootstrap.selection?.kind).toBe("failure");
    });

    it.each([
      ["SSR", () => ssrAnswer(), "ssr"],
      ["CSR", (): UiBootstrapAnswerV1 => ({ kind: "csr", reason: "route-unmatched" }), "csr-exact"],
    ] as const)("states it on a %s reload-target document", async (_label, answer, selection) => {
      const a = fixture(0, true);
      const b = fixture(1, true);
      const live = await opened(
        {
          auth: roleAuth(),
          open: async () => answer(),
          reserve: async (_record, request) => ({
            revision: 1,
            kind: "reserved",
            attemptId: request.attemptId,
            releaseImageId: `b3:${"c".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
          }),
        },
        [a, b],
      );
      const old = await documentBootstrap(
        await live.gateway.handle(browserRequest("/", cookieOf(cookie))),
      );
      await live.served.reopen(b.request, { record: b.record });
      const snapshot = (await (
        await live.gateway.handle(clientRequest("/__karst/project/snapshot", old.browserClientId))
      ).json()) as { cursor: ProjectBrowserCursorV1; release: ProjectBrowserReleaseV1 };
      const reserved = await live.gateway.handle(
        clientRequest(PROJECT_RELOAD_TARGET_PATH, old.browserClientId, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "content-type": "application/json",
            ...cookieOf(cookie).headers,
          },
          body: JSON.stringify({
            revision: 1,
            kind: "reload-target",
            cursor: snapshot.cursor,
            versionId: snapshot.release.versionId,
          }),
        }),
      );
      expect(reserved.status).toBe(200);
      const { reloadTargetId } = ownProjectReloadTargetGrantV1(await reserved.json());
      const response = await live.gateway.handle(
        browserRequest("/", cookieOf(cookie, [`host-reload-3000=${reloadTargetId}`])),
      );
      expect(live.calls.filter((call) => call.kind === "open").at(-1)!.request).toMatchObject({
        attemptId: reloadTargetId,
        reserved: true,
      });
      const bootstrap = await stated(response, withheld);
      expect(bootstrap.selection?.kind).toBe(selection);
    });
  });

  it("reads the session and its role once per document", async () => {
    const auth = roleAuth();
    const { gateway } = await opened({ auth, open: async () => ssrAnswer() });
    await (await gateway.handle(browserRequest("/", cookieOf("session=plain")))).text();
    expect(auth.readSession).toHaveBeenCalledOnce();
  });

  it("takes a role change at the next document, in either direction", async () => {
    const auth = roleAuth();
    let role: PlatformRole | null = null;
    auth.readSession.mockImplementation(async () => ({
      kind: "session",
      userId: "u1",
      name: "User",
      email: "user@example.test",
      sessionId: "s-u1",
      expiresAt: Date.now() + 3_600_000,
      platformRole: role,
      roles: [],
    }));
    const { gateway } = await opened({ ssr: false, auth });
    const document = async () => gateway.handle(browserRequest("/", cookieOf("session=u1")));
    await stated(await document(), true);
    role = "author";
    await stated(await document(), false);
    role = null;
    await stated(await document(), true);
  });

  it("answers KST_ACCOUNT_STORE_UNAVAILABLE on a store fault, with no document for any role and no host call", async () => {
    for (const faulted of [{ readSession: vi.fn(async () => STORE_FAULT()) }]) {
      const live = await opened({
        auth: { ...roleAuth(), ...faulted },
        open: async () => ssrAnswer(),
      });
      for (const init of [{}, { method: "HEAD" }]) {
        const response = await live.gateway.handle(
          browserRequest("/", { ...cookieOf("session=admin"), ...init }),
        );
        expect(response.status).toBe(503);
        if (init.method === undefined)
          expect(((await response.json()) as { code: string }).code).toBe(
            "KST_ACCOUNT_STORE_UNAVAILABLE",
          );
      }
      expect(live.calls.filter((call) => call.kind === "open")).toEqual([]);
    }
  });

  it("serves an author the bytes of an auth-disabled document but its user tag; off, it states nothing", async () => {
    const answers = [
      ["SSR", () => ssrAnswer()],
      ["CSR fallback", () => ELIGIBLE_FAILURE],
    ] as const;
    const withoutTag = (html: string) => html.replace(/,"userTag":"[^"]*"/u, "");
    const volatile = (html: string) => html.replace(/pb[ca]1_\w+/gu, "<id>");
    for (const [label, answer] of answers) {
      const body = async (auth?: ReturnType<typeof roleAuth>) => {
        const { gateway } = await opened({
          open: async () => answer(),
          ...(auth === undefined ? {} : { auth }),
        });
        return (await gateway.handle(browserRequest("/", cookieOf("session=author")))).text();
      };
      const off = await body();
      expect([label, off.includes("helmWithheld")]).toEqual([label, false]);
      expect([label, off.includes("userTag")]).toEqual([label, false]);
      expect([label, off.includes("<aside data-helm-shell")]).toEqual([label, true]);
      const on = await body(roleAuth());
      expect([label, on.includes('"userTag":"')]).toEqual([label, true]);
      expect([label, volatile(withoutTag(on))]).toEqual([label, volatile(off)]);
    }
  });

  it("states the project's partial preview fence in every document's bootstrap only when it is set", async () => {
    for (const [label, answer] of [
      ["SSR", () => ssrAnswer()],
      ["CSR fallback", () => ELIGIBLE_FAILURE],
    ] as const) {
      const read = async (partialPreviewFence?: true) => {
        const { gateway } = await opened({
          open: async () => answer(),
          ...(partialPreviewFence === undefined ? {} : { partialPreviewFence }),
        });
        return documentBootstrap(await gateway.handle(browserRequest("/")));
      };
      expect([label, await read()]).not.toHaveProperty("1.partialPreviewFence");
      expect([label, (await read(true)).partialPreviewFence]).toEqual([label, true]);
    }
  });

  describe("the tag of the page's user", () => {
    const tagOf = (response: Response) => response.headers.get(PROJECT_USER_TAG_HEADER);
    const documentTag = async (
      gateway: ReturnType<typeof ssrGateway>["gateway"],
      cookie: string | undefined,
    ) =>
      (await documentBootstrap(await gateway.handle(browserRequest("/", cookieOf(cookie)))))
        .userTag;

    it("states one opaque tag per user on every document, and reads no session for it", async () => {
      const auth = roleAuth();
      const { gateway } = await opened({ ssr: false, auth });
      const plain = await documentTag(gateway, "session=plain");
      expect(auth.readSession).toHaveBeenCalledOnce();
      const author = await documentTag(gateway, "session=author");
      const signedOut = await documentTag(gateway, undefined);
      expect(new Set([plain, author, signedOut]).size).toBe(3);
      expect(plain).not.toContain("plain");
      expect(await documentTag(gateway, "session=plain")).toBe(plain);
    });

    it("answers it on the read a page asks with, as the document stated it", async () => {
      const auth = roleAuth();
      const { gateway } = await opened({ ssr: false, auth });
      for (const cookie of ["session=plain", undefined]) {
        auth.readSession.mockClear();
        const read = await gateway.handle(browserRequest(PROJECT_USER_TAG_PATH, cookieOf(cookie)));
        expect(read.status).toBe(204);
        expect(read.headers.get("cache-control")).toBe("no-store");
        expect(tagOf(read)).toBe(await documentTag(gateway, cookie));
        // The tag's read, then the document's: nothing else asked for the session.
        expect(auth.readSession).toHaveBeenCalledTimes(2);
      }
    });

    it("answers KST_ACCOUNT_STORE_UNAVAILABLE on a store fault, with no tag", async () => {
      const { gateway } = await opened({
        ssr: false,
        auth: { ...roleAuth(), readSession: vi.fn(async () => STORE_FAULT()) },
      });
      const read = await gateway.handle(browserRequest(PROJECT_USER_TAG_PATH));
      expect(read.status).toBe(503);
      expect(tagOf(read)).toBeNull();
    });

    it("states each /_server answer's user over anything the host set, with auth enabled only", async () => {
      const answering = async (auth?: ReturnType<typeof roleAuth>) => {
        const { gateway } = await opened({
          ssr: false,
          forward: async () =>
            Response.json({}, { headers: { [PROJECT_USER_TAG_HEADER]: "authored" } }),
          ...(auth === undefined ? {} : { auth }),
        });
        const member = cookieOf("session=plain").headers;
        const page = await documentBootstrap(
          await gateway.handle(browserRequest("/", { headers: member })),
        );
        const snapshot = (await (
          await gateway.handle(clientRequest("/__karst/project/snapshot", page.browserClientId))
        ).json()) as { release: ProjectBrowserReleaseV1 };
        const answer = await gateway.handle(
          clientRequest("/_server/data/ref", page.browserClientId, {
            headers: { ...member, ...releaseHeaders(snapshot.release) },
          }),
        );
        expect(answer.status).toBe(200);
        return { answer, page };
      };
      const on = await answering(roleAuth());
      expect(tagOf(on.answer)).toBe(on.page.userTag);
      const off = await answering();
      expect(off.page).not.toHaveProperty("userTag");
      expect(tagOf(off.answer)).toBe("authored");
    });

    it("leaves the read's path unanswered with auth disabled", async () => {
      const { gateway } = await opened({ ssr: false });
      const read = await gateway.handle(browserRequest(PROJECT_USER_TAG_PATH));
      expect(read.status).not.toBe(204);
      expect(tagOf(read)).toBeNull();
    });
  });
});

describe("user identity at the gateway", () => {
  const INSTANCE = "pii1_gateway-identity";
  const ENTRIES = [
    { method: "GET", path: "/api/items/:id" },
    { method: "POST", path: "/api/items/:id" },
  ];
  const signer = createUserAssertionSigner(INSTANCE);
  const verify = createUserAssertionVerifier(signer.verification);
  let directory: string;
  let auth: ProjectAuth;
  let session: string;
  let invite: string;
  let prefix: string;
  let claims: UserAssertionClaims;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "karst-gateway-identity-"));
    auth = await openProjectAuth({
      stateDirectory: join(directory, "auth"),
      signup: "open",
      writeTerminal: () => undefined,
      appRoles: ["staff"],
    });
    const host = { host: new URL(ORIGIN).host };
    const client = { remoteAddress: "10.60.0.1" };
    const opened = await auth.handle(
      new Request(`${ORIGIN}${(await auth.issueAdminLink())!}`, { headers: host }),
      client,
    );
    invite = opened.headers.getSetCookie()[0]!.split(";", 1)[0]!;
    const signedUp = await auth.handle(
      new Request(`${ORIGIN}/__karst/auth/sign-up/email`, {
        method: "POST",
        headers: { ...host, origin: ORIGIN, cookie: invite, "content-type": "application/json" },
        body: JSON.stringify({ email: "a@example.test", password: "a long password", name: "a" }),
      }),
      client,
    );
    session = signedUp.headers
      .getSetCookie()
      .find((line) => line.includes(".session_token="))!
      .split(";", 1)[0]!;
    prefix = session.split(".", 1)[0]!;
    const read = await auth.readSession(new Headers({ cookie: session }));
    if (read?.kind !== "session") throw new Error("expected a session");
    // The stored name and address, as the account was created: each carrier's assertion states them.
    claims = {
      sub: read.userId,
      sid: read.sessionId,
      name: "a",
      email: "a@example.test",
      platformRole: read.platformRole,
      roles: read.roles,
    };
  });
  afterAll(async () => {
    auth.close();
    await rm(directory, { recursive: true, force: true });
  });

  /** The real forwarding authority over a handler that records its request. */
  async function served(
    options: {
      readonly authEnabled?: boolean;
      readonly readSession?: ProjectAuth["readSession"];
      readonly answer?: () => Response;
    } = {},
  ) {
    const value = fixture(0, false, { httpEntries: ENTRIES });
    const handler: Request[] = [];
    const authEnabled = options.authEnabled !== false;
    const live = harness(
      [value],
      ORIGIN,
      createLocalProcessProjectBrowserApplicationAuthority({
        fetch: async (input, init) => {
          handler.push(new Request(input, init));
          return options.answer?.() ?? new Response("handled");
        },
        ...(authEnabled ? { isLoginCookie: auth.isLoginCookie } : {}),
      }),
      undefined,
      undefined,
      undefined,
      undefined,
      authEnabled
        ? {
            auth: {
              ...auth,
              ...(options.readSession === undefined ? {} : { readSession: options.readSession }),
              mintUserAssertion: signer.mint,
              routeGate: GATE_STUB.routeGate,
            },
          }
        : {},
    );
    await live.served.reopen(value.request, { record: value.record });
    return { ...live, value, handler };
  }

  /** One request per forwarding carrier. A server function needs a document's client and release. */
  const CARRIERS = {
    "HTTP entry": async (
      gateway: ReturnType<typeof harness>["gateway"],
      headers: Record<string, string>,
    ) =>
      gateway.handle(
        browserRequest("/api/items/7", { headers: { accept: "application/json", ...headers } }),
      ),
    storage: async (
      gateway: ReturnType<typeof harness>["gateway"],
      headers: Record<string, string>,
    ) => gateway.handle(browserRequest("/storage/blob", { headers })),
    "server function": async (
      gateway: ReturnType<typeof harness>["gateway"],
      headers: Record<string, string>,
    ) => {
      const browser = await bootstrap(gateway);
      const { release } = (await (
        await gateway.handle(clientRequest("/__karst/project/snapshot", browser.browserClientId))
      ).json()) as { release: ProjectBrowserReleaseV1 };
      return gateway.handle(
        clientRequest("/_server/data/sha256%3Aread", browser.browserClientId, {
          headers: { ...releaseHeaders(release), ...headers },
        }),
      );
    },
  } as const;
  const CARRIER_NAMES = Object.keys(CARRIERS) as (keyof typeof CARRIERS)[];

  it.each(CARRIER_NAMES)(
    "%s: a signed-in request carries a verifiable assertion in place of a forged one",
    async (carrier) => {
      const { gateway, handler } = await served();
      const response = await CARRIERS[carrier](gateway, {
        cookie: session,
        [USER_ASSERTION_HEADER]: "forged",
      });
      const now = Date.now();
      expect(response.status).toBe(200);
      const token = handler.at(-1)!.headers.get(USER_ASSERTION_HEADER)!;
      expect(token).not.toBe("forged");
      expect(verify(token, now)).toEqual(claims);
      expect(
        createUserAssertionVerifier({ ...signer.verification, audience: "other" })(token, now),
      ).toBeNull();
    },
  );

  it.each(CARRIER_NAMES)(
    "%s: a client's own assertion, however well formed, cannot raise a role",
    async (carrier) => {
      const { gateway, handler } = await served();
      const now = Date.now();
      const forged = createUserAssertionSigner(INSTANCE).mint(
        { ...claims, platformRole: "admin", roles: ["staff", "accountant"] },
        now,
      );
      const signedIn = await CARRIERS[carrier](gateway, {
        cookie: session,
        [USER_ASSERTION_HEADER]: forged,
      });
      expect(signedIn.status).toBe(200);
      expect(verify(handler.at(-1)!.headers.get(USER_ASSERTION_HEADER)!, Date.now())).toEqual(
        claims,
      );
      const signedOut = await CARRIERS[carrier](gateway, { [USER_ASSERTION_HEADER]: forged });
      expect(signedOut.status).toBe(200);
      expect(handler.at(-1)!.headers.get(USER_ASSERTION_HEADER)).toBeNull();
    },
  );

  it.each(CARRIER_NAMES)(
    "%s: a role change reaches the next request's assertion, with no sign-in",
    async (carrier) => {
      const { gateway, handler } = await served();
      const stated = async () => {
        await CARRIERS[carrier](gateway, { cookie: session });
        return verify(handler.at(-1)!.headers.get(USER_ASSERTION_HEADER)!, Date.now());
      };
      expect(await stated()).toEqual(claims);
      await auth.accounts.setAppRoles(claims.sub, claims.sub, ["staff"]);
      expect(await stated()).toEqual({ ...claims, roles: ["staff"] });
      await auth.accounts.setAppRoles(claims.sub, claims.sub, []);
      expect(await stated()).toEqual(claims);
    },
  );

  it.each(CARRIER_NAMES)(
    "%s: a signed-out request carries nothing, forged or not",
    async (carrier) => {
      const { gateway, handler } = await served();
      expect((await CARRIERS[carrier](gateway, { [USER_ASSERTION_HEADER]: "forged" })).status).toBe(
        200,
      );
      expect(handler.at(-1)!.headers.get(USER_ASSERTION_HEADER)).toBeNull();
    },
  );

  it.each(CARRIER_NAMES)(
    "%s: a handler never holds the session, and cannot set or clear it",
    async (carrier) => {
      const other = "karst-000000000000.session_token=another-project";
      const { gateway, handler } = await served({
        answer: () => {
          const headers = new Headers();
          for (const line of [
            `${prefix}.session_token=stolen; Path=/`,
            `__Secure-${prefix}.session_token=stolen; Path=/; Secure`,
            `${prefix}.invite=; Max-Age=0`,
            "theme=dark; Path=/",
          ]) {
            headers.append("set-cookie", line);
          }
          return new Response("handled", { headers });
        },
      });
      const response = await CARRIERS[carrier](gateway, {
        cookie: `theme=light; ${session}; ${invite}; __Secure-${session}; ${other}`,
      });
      expect(handler.at(-1)!.headers.get("cookie")).toBe(`theme=light; ${other}`);
      expect(response.headers.getSetCookie()).toEqual(["theme=dark; Path=/"]);
    },
  );

  it("reads a nameless cookie's value as the name a browser will send back", async () => {
    const { gateway, handler } = await served({
      answer: () => {
        const headers = new Headers();
        for (const line of [
          `=${prefix}.session_token=stolen; Path=/`,
          `= __Secure-${prefix}.session_token=stolen; Path=/`,
          `==${prefix}.session_token=stolen`,
          `${prefix}.session_token; Path=/`,
          "=theme=dark",
          "bare",
        ]) {
          headers.append("set-cookie", line);
        }
        return new Response("handled", { headers });
      },
    });
    const response = await CARRIERS.storage(gateway, {
      cookie: `=${session}; theme=light; bare; ${prefix}.session_token`,
    });
    expect(response.headers.getSetCookie()).toEqual(["=theme=dark", "bare"]);
    expect(handler.at(-1)!.headers.get("cookie")).toBe("theme=light; bare");
  });

  describe("an assertion outlasted by its request's body", () => {
    afterEach(() => {
      vi.useRealTimers();
    });
    /** The next read of this body takes longer than an assertion lives. */
    const slowBody = () =>
      new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            vi.setSystemTime(Date.now() + (USER_ASSERTION_LIFETIME_SEC + 1) * 1_000);
            controller.enqueue(enc.encode("[]"));
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );

    it.each(["HTTP entry", "server function"] as const)(
      "%s: still arrives fresh",
      async (carrier) => {
        vi.useFakeTimers({ toFake: ["Date"] });
        const { gateway, handler } = await served();
        const started = Date.now();
        let path = "/api/items/7";
        const headers: Record<string, string> = {
          accept: "application/json",
          origin: ORIGIN,
          cookie: session,
        };
        if (carrier === "server function") {
          const browser = await bootstrap(gateway);
          const { release } = (await (
            await gateway.handle(
              clientRequest("/__karst/project/snapshot", browser.browserClientId),
            )
          ).json()) as { release: ProjectBrowserReleaseV1 };
          path = "/_server/data/sha256%3Aread";
          Object.assign(headers, releaseHeaders(release), {
            [PROJECT_BROWSER_CLIENT_HEADER]: browser.browserClientId,
          });
        }
        const init = { method: "POST", headers, body: slowBody(), duplex: "half" } as RequestInit;
        expect((await gateway.handle(browserRequest(path, init))).status).toBe(200);
        // The clock stands where the body left it, which is when the assertion reached the host.
        expect(Date.now()).toBeGreaterThan(started + USER_ASSERTION_LIFETIME_SEC * 1_000);
        expect(verify(handler.at(-1)!.headers.get(USER_ASSERTION_HEADER)!, Date.now())).toEqual(
          claims,
        );
      },
    );
  });

  it("removes the header entirely when the session was the only cookie", async () => {
    const { gateway, handler } = await served();
    await CARRIERS.storage(gateway, { cookie: session });
    expect(handler.at(-1)!.headers.has("cookie")).toBe(false);
  });

  it("states no user for a state-changing request with no same-origin Origin", async () => {
    const readSession = vi.fn(auth.readSession);
    const { gateway, handler } = await served({ readSession });
    const post = (headers: Record<string, string>) =>
      gateway.handle(
        browserRequest("/api/items/7", {
          method: "POST",
          headers: { cookie: session, ...headers },
          body: "{}",
        }),
      );
    // A webhook, or anything else with the browser's cookie and no Origin, runs as nobody.
    expect((await post({})).status).toBe(200);
    expect(handler.at(-1)!.headers.get(USER_ASSERTION_HEADER)).toBeNull();
    expect(handler.at(-1)!.headers.has("cookie")).toBe(false);
    expect(await handler.at(-1)!.text()).toBe("{}");
    expect(readSession).not.toHaveBeenCalled();
    // A cross-site POST never reaches the handler.
    const forwards = handler.length;
    const crossSite = await post({ origin: "http://evil.example" });
    expect([crossSite.status, await crossSite.text()]).toEqual([403, "project-origin-refused"]);
    expect(handler).toHaveLength(forwards);
    // The page's own POST acts as the user.
    expect((await post({ origin: ORIGIN })).status).toBe(200);
    expect(verify(handler.at(-1)!.headers.get(USER_ASSERTION_HEADER)!, Date.now())).toEqual(claims);
    expect(readSession).toHaveBeenCalledTimes(1);
  });

  it("answers the store's fault on every carrier and document, and forwards nothing", async () => {
    const fault = async () =>
      ({
        kind: "fault",
        response: Response.json({ code: "KST_ACCOUNT_STORE_UNAVAILABLE" }, { status: 503 }),
      }) as const;
    const { gateway, handler } = await served({ readSession: fault });
    const coded = async (response: Response) => {
      expect([response.status, ((await response.json()) as { code: string }).code]).toEqual([
        503,
        "KST_ACCOUNT_STORE_UNAVAILABLE",
      ]);
    };
    await coded(await CARRIERS["HTTP entry"](gateway, { cookie: session }));
    await coded(await CARRIERS.storage(gateway, { cookie: session }));
    await coded(
      await gateway.handle(browserRequest("/", { headers: { "sec-fetch-dest": "document" } })),
    );
    await coded(
      await gateway.handle(
        browserRequest("/_server/query-refresh", {
          method: "POST",
          headers: { origin: ORIGIN },
          body: "[]",
        }),
      ),
    );
    expect(handler).toEqual([]);
  });

  it("reads once per request, and not at all where identity has no use", async () => {
    const readSession = vi.fn(auth.readSession);
    const value = fixture(0, false, { httpEntries: ENTRIES });
    const live = harness(
      [value],
      ORIGIN,
      {
        async forward() {
          return new Response("operation");
        },
        // A GET handler that declines falls through to the document: two identity routes, one read.
        async forwardHttpEntry() {
          return new Response(null, {
            status: 404,
            headers: { [HTTP_ENTRY_PAGE_FALL_THROUGH_HEADER]: "1" },
          });
        },
      },
      undefined,
      undefined,
      undefined,
      undefined,
      {
        auth: {
          ...auth,
          readSession,
          mintUserAssertion: signer.mint,
          routeGate: GATE_STUB.routeGate,
        },
      },
    );
    await live.served.reopen(value.request, { record: value.record });
    const document = await live.gateway.handle(
      browserRequest("/api/items/7", {
        headers: { accept: "application/json", cookie: session },
      }),
    );
    expect(await document.text()).toContain("data-project-bootstrap");
    expect(readSession).toHaveBeenCalledTimes(1);
    readSession.mockClear();

    const browser = await bootstrap(live.gateway);
    expect(readSession).toHaveBeenCalledTimes(1);
    readSession.mockClear();
    const asset = /<script[^>]+src="([^"]+)"/u.exec(
      await (await live.gateway.handle(browserRequest("/"))).text(),
    )?.[1];
    readSession.mockClear();
    expect((await live.gateway.handle(browserRequest(asset!))).status).toBe(200);
    expect(
      (
        await live.gateway.handle(
          clientRequest("/__karst/project/snapshot", browser.browserClientId, {
            headers: { cookie: session },
          }),
        )
      ).status,
    ).toBe(200);
    expect(readSession).not.toHaveBeenCalled();
  });

  describe("closing live bindings when sessions end", () => {
    let nextAddress = 0;
    /** A fresh account and session per case: these routes end the sessions they are given. */
    const signedUp = async (name: string) => {
      const response = await auth.handle(
        browserRequest("/__karst/auth/sign-up/email", {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body: JSON.stringify({ email: `${name}@example.test`, password: PASSWORD, name }),
        }),
        { remoteAddress: `10.60.1.${String((nextAddress += 1))}` },
      );
      expect(response.status).toBe(200);
      const cookie = response.headers
        .getSetCookie()
        .find((line) => line.includes(".session_token="))!
        .split(";", 1)[0]!;
      const read = await auth.readSession(new Headers({ cookie }));
      if (read?.kind !== "session") throw new Error("expected a session");
      return { cookie, userId: read.userId, sessionId: read.sessionId };
    };
    const PASSWORD = "a long password";
    /** Through the gateway's own route, from an address the limiter has not seen. */
    const authPost = (
      gateway: ReturnType<typeof harness>["gateway"],
      path: string,
      cookie: string,
      body: object = {},
    ) =>
      gateway.handle(
        browserRequest(`/__karst/auth/${path}`, {
          method: "POST",
          headers: { origin: ORIGIN, cookie, "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        { remoteAddress: `10.60.2.${String((nextAddress += 1))}` },
      );
    /** The real authority over children that answer as `answer` says; the gateway serves `values`. */
    async function closing(
      values: readonly ReturnType<typeof fixture>[] = [fixture(0)],
      answer: (url: URL) => Response | Promise<Response> = () => new Response("{}"),
    ) {
      const calls: { url: URL; authorization: string | null; body: unknown }[] = [];
      const live = harness(
        [...values],
        ORIGIN,
        createLocalProcessProjectBrowserApplicationAuthority({
          fetch: async (input, init) => {
            const request = new Request(input, init);
            calls.push({
              url: new URL(request.url),
              authorization: request.headers.get("authorization"),
              body: JSON.parse(await request.text()) as unknown,
            });
            return answer(new URL(request.url));
          },
          isLoginCookie: auth.isLoginCookie,
        }),
        undefined,
        undefined,
        undefined,
        undefined,
        { auth: { ...auth, mintUserAssertion: signer.mint, routeGate: GATE_STUB.routeGate } },
      );
      for (const value of values) await live.served.reopen(value.request, { record: value.record });
      return { gateway: live.gateway, calls };
    }

    it("sign-out asks the host to close the session it deleted, and no other", async () => {
      const value = fixture(0);
      const { gateway, calls } = await closing([value]);
      const ada = await signedUp("sign-out-ada");
      const response = await authPost(gateway, "sign-out", ada.cookie);
      expect(response.status).toBe(200);
      expect(calls).toEqual([
        {
          url: new URL(`http://127.0.0.1:4100${QUERY_BINDING_CLOSE_PATH_V1}`),
          authorization: `Bearer ${"1".repeat(32)}`,
          body: { userId: ada.userId, sessions: { only: ada.sessionId } },
        },
      ]);
    });

    it("revoke-sessions closes all of the user's", async () => {
      const { gateway, calls } = await closing();
      const ada = await signedUp("revoke-ada");
      expect((await authPost(gateway, "revoke-sessions", ada.cookie)).status).toBe(200);
      expect(calls.map((call) => call.body)).toEqual([{ userId: ada.userId, sessions: "all" }]);
    });

    it("revoke-other-sessions closes all but the session asking", async () => {
      const { gateway, calls } = await closing();
      const ada = await signedUp("others-ada");
      expect((await authPost(gateway, "revoke-other-sessions", ada.cookie)).status).toBe(200);
      expect(calls.map((call) => call.body)).toEqual([
        { userId: ada.userId, sessions: { except: ada.sessionId } },
      ]);
    });

    it("change-password closes all of the user's with revocation, and nothing without", async () => {
      const { gateway, calls } = await closing();
      const ada = await signedUp("password-ada");
      const replaced = "another long password";
      const kept = await authPost(gateway, "change-password", ada.cookie, {
        currentPassword: PASSWORD,
        newPassword: replaced,
      });
      expect(kept.status).toBe(200);
      expect(calls).toEqual([]);
      const revoked = await authPost(gateway, "change-password", ada.cookie, {
        currentPassword: replaced,
        newPassword: PASSWORD,
        revokeOtherSessions: true,
      });
      expect(revoked.status).toBe(200);
      expect(calls.map((call) => call.body)).toEqual([{ userId: ada.userId, sessions: "all" }]);
    });

    it("calls no host on a failed answer or on a route that ends nothing", async () => {
      const { gateway, calls } = await closing();
      const ada = await signedUp("failed-ada");
      const wrong = await authPost(gateway, "change-password", ada.cookie, {
        currentPassword: "not the password",
        newPassword: PASSWORD,
        revokeOtherSessions: true,
      });
      expect(wrong.status).toBe(400);
      expect((await authPost(gateway, "revoke-sessions", "")).status).toBe(401);
      const signIn = await authPost(gateway, "sign-in/email", "", {
        email: "failed-ada@example.test",
        password: PASSWORD,
      });
      expect(signIn.status).toBe(200);
      expect(calls).toEqual([]);
    });

    it("reaches each live child once: a retained predecessor too, and a shared one once", async () => {
      const { gateway, calls } = await closing([
        fixture(0),
        fixture(1),
        fixture(2, false, { serverOnlySuccessor: true }),
      ]);
      const ada = await signedUp("children-ada");
      expect((await authPost(gateway, "sign-out", ada.cookie)).status).toBe(200);
      // fixture(2) shares fixture(0)'s host child.
      expect(calls.map((call) => call.url.port).sort()).toEqual(["4100", "4101"]);
    });

    it("keeps the sign-out's answer when a child fails, ignores a child that is gone, and names the failure", async () => {
      const values = [fixture(0), fixture(1), fixture(2)];
      const { gateway } = await closing(values, (url) => {
        if (url.port === "4100") {
          throw Object.assign(new TypeError("fetch failed"), {
            cause: { code: "ECONNREFUSED" },
          });
        }
        return new Response("no", { status: url.port === "4101" ? 500 : 200 });
      });
      const ada = await signedUp("failure-ada");
      const response = await authPost(gateway, "sign-out", ada.cookie);
      expect(response.status).toBe(200);
      expect(response.headers.getSetCookie().join()).toContain("Max-Age=0");
      expect(await auth.readSession(new Headers({ cookie: ada.cookie }))).toBeNull();

      const refused = vi.fn(async () => new Response("no", { status: 500 }));
      await expect(
        createLocalProcessProjectBrowserApplicationAuthority({
          fetch: refused,
        }).closeQueryBindings!(
          values.map((value) => value.record),
          { userId: ada.userId, sessions: "all" },
        ),
      ).rejects.toThrow("3 of 3 host children did not answer");
      const gone = vi.fn(async () => {
        throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
      });
      await expect(
        createLocalProcessProjectBrowserApplicationAuthority({
          fetch: gone,
        }).closeQueryBindings!(
          values.map((value) => value.record),
          { userId: ada.userId, sessions: "all" },
        ),
      ).resolves.toBeUndefined();
    });

    it.each([true, false])(
      "refuses the host route to a browser with authEnabled=%s",
      async (authEnabled) => {
        const { gateway, handler } = await served({ authEnabled });
        const response = await gateway.handle(
          browserRequest(QUERY_BINDING_CLOSE_PATH_V1, {
            method: "POST",
            headers: { origin: ORIGIN, "content-type": "application/json" },
            body: JSON.stringify({ userId: claims.sub, sessions: "all" }),
          }),
        );
        expect(response.status).toBe(404);
        expect(await response.text()).toBe("project-host-control-route-refused");
        expect(handler).toEqual([]);
      },
    );
  });

  it("with auth disabled, drops only a forged header and touches nothing else", async () => {
    const { gateway, handler } = await served({
      authEnabled: false,
      answer: () =>
        new Response("handled", { headers: { "set-cookie": `${prefix}.session_token=own` } }),
    });
    const cookie = `${session}; ${invite}`;
    for (const carrier of CARRIER_NAMES) {
      const response = await CARRIERS[carrier](gateway, {
        cookie,
        [USER_ASSERTION_HEADER]: "forged",
      });
      expect(handler.at(-1)!.headers.get(USER_ASSERTION_HEADER)).toBeNull();
      expect(handler.at(-1)!.headers.get("cookie")).toBe(cookie);
      expect(response.headers.getSetCookie()).toEqual([`${prefix}.session_token=own`]);
    }
  });

  it("rebuilds a request only for a forged header, keeping its body and its abort", async () => {
    const seen: Request[] = [];
    const value = fixture(0, false, { httpEntries: ENTRIES });
    const live = harness([value], ORIGIN, {
      async forward() {
        return new Response("operation");
      },
      async forwardHttpEntry(_record, request) {
        seen.push(request);
        return new Response("handled");
      },
    });
    await live.served.reopen(value.request, { record: value.record });
    const plain = browserRequest("/api/items/7", { method: "POST", body: "plain" });
    await live.gateway.handle(plain);
    expect(seen.at(-1)).toBe(plain);

    const leaving = new AbortController();
    await live.gateway.handle(
      browserRequest("/api/items/7", {
        method: "POST",
        headers: { [USER_ASSERTION_HEADER]: "forged" },
        // A stream, as the listener's request has.
        body: new Blob(["kept"]).stream(),
        duplex: "half",
        signal: leaving.signal,
      } as RequestInit),
    );
    expect(seen.at(-1)!.headers.has(USER_ASSERTION_HEADER)).toBe(false);
    expect(await seen.at(-1)!.text()).toBe("kept");
    leaving.abort();
    expect(seen.at(-1)!.signal.aborted).toBe(true);
  });

  it("states the user on a reload target's reservation and an attempt's forward", async () => {
    const stub = {
      ...GATE_STUB,
      handle: async () => new Response(),
      readSession: async () => ({
        kind: "session" as const,
        userId: "u1",
        name: "User",
        email: "user@example.test",
        sessionId: "s1",
        expiresAt: Date.now() + 3_600_000,
        platformRole: null,
        roles: [],
      }),
      mintUserAssertion: ({ sub, sid }: { sub: string; sid: string }) => `signed:${sub}:${sid}`,
    };
    const a = fixture(0, true);
    const b = fixture(1, true);
    const live = ssrGateway([a, b], { ssr: false, auth: stub });
    await live.served.reopen(a.request, { record: a.record });
    const old = await documentBootstrap(await live.gateway.handle(browserRequest("/")));
    await live.served.reopen(b.request, { record: b.record });
    const snapshot = (await (
      await live.gateway.handle(clientRequest("/__karst/project/snapshot", old.browserClientId))
    ).json()) as { cursor: ProjectBrowserCursorV1; release: ProjectBrowserReleaseV1 };
    const reserve = await live.gateway.handle(
      clientRequest(PROJECT_RELOAD_TARGET_PATH, old.browserClientId, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({
          revision: 1,
          kind: "reload-target",
          cursor: snapshot.cursor,
          versionId: snapshot.release.versionId,
        }),
      }),
    );
    expect(reserve.status).toBe(200);
    expect(live.stated.at(-1)).toEqual({ kind: "reserve", userAssertion: "signed:u1:s1" });

    const held = ssrGateway([a], { open: async () => ssrAnswer("/team"), auth: stub });
    await held.served.reopen(a.request, { record: a.record });
    const document = await documentBootstrap(
      await held.gateway.handle(
        browserRequest("/team", { headers: { "sec-fetch-dest": "document" } }),
      ),
    );
    expect(held.stated.at(-1)).toEqual({ kind: "open", userAssertion: "signed:u1:s1" });
    if (document.selection?.kind !== "ssr") throw new Error("expected an SSR document");
    const { grant } = document.selection;
    expect(
      (
        await held.gateway.handle(
          attemptRequest(
            "/_server/query-refresh",
            document.browserClientId,
            grant.attemptId,
            grant.release,
            { method: "POST", headers: { origin: ORIGIN }, body: "[]" },
          ),
        )
      ).status,
    ).toBe(200);
    expect(held.stated.at(-1)).toEqual({ kind: "forward", userAssertion: "signed:u1:s1" });
  });

  it("puts the assertion on every host control route, and nothing with none", async () => {
    const value = fixture(0);
    const stated: (string | null)[] = [];
    const authority = createLocalProcessProjectBrowserApplicationAuthority({
      fetch: async (_input, init) => {
        stated.push(new Headers(init!.headers).get(USER_ASSERTION_HEADER));
        return Response.json({});
      },
    });
    const { record } = value;
    const body = {} as never;
    const signal = new AbortController().signal;
    const calls = (assertion?: () => string) => [
      authority.bootstrap!.open(record, body, signal, assertion),
      authority.bootstrap!.reserve(record, body, assertion),
      authority.uiDelivery!.attach(record, body, assertion),
      authority.uiDelivery!.issue(record, body, assertion),
      authority.uiDelivery!.open(record, body, signal, assertion),
      authority.uiDelivery!.settle(record, body, assertion),
      authority.uiDelivery!.recover(record, body, assertion),
      authority.uiDelivery!.handoff!(record, body, assertion),
      authority.uiDelivery!.retire(record, body, assertion),
      authority.uiDelivery!.navigate(record, body, assertion),
      authority.uiDelivery!.routeReceipt(record, body, assertion),
      authority.uiDelivery!.discardPromotion(record, body, assertion),
    ];
    // The empty answer fails each verb's own parse afterwards; only the request matters here.
    await Promise.allSettled(calls(() => "signed"));
    expect(stated).toEqual(Array.from({ length: 12 }, () => "signed"));
    stated.length = 0;
    await Promise.allSettled(calls());
    expect(stated).toEqual(Array.from({ length: 12 }, () => null));
  });
});

// The reach rule on the program routes, over the real gate and the real owners of an absent answer:
// activations, runner, saver, lifetimes and questions, with stub stores holding nothing.
describe("a program's reach, with auth enabled", () => {
  const PRIVATE = "ada-notes";
  const ACTIVATION = "activation-1";
  const REVISION = `mpr1_b3:${"c".repeat(32)}`;
  const QUESTION = "/__karst/program/questions/question-1";
  const ROLES: Readonly<Record<string, PlatformRole | null>> = {
    ada: null,
    cid: null,
    bob: "author",
    olga: "admin",
  };
  const STYLES = {
    epochId: "sae1_b3:epoch",
    candidates: ["w-13"],
    classes: ["w-13"],
    entries: [],
    support: [],
  };

  /** A session named by the cookie, and a role from `ROLES`. */
  function reachAuth(overrides: Record<string, unknown> = {}) {
    const handles: { close?: Parameters<ProjectAuth["handle"]>[2] } = {};
    const readSession = vi.fn(async (headers: Headers) => {
      const user = /(?:^|; )session=(\w+)/u.exec(headers.get("cookie") ?? "")?.[1];
      return user === undefined
        ? null
        : {
            kind: "session" as const,
            // `ada2` is Ada on another device.
            userId: user.replace(/\d+$/u, ""),
            name: "User",
            email: "user@example.test",
            sessionId: `s-${user}`,
            expiresAt: Date.now() + 3_600_000,
            platformRole: ROLES[user.replace(/\d+$/u, "")]!,
            roles: [],
          };
    });
    const auth = {
      handle: async (
        _request: Request,
        _socket: unknown,
        close: Parameters<ProjectAuth["handle"]>[2],
      ) => {
        handles.close = close;
        return new Response();
      },
      readSession,
      mintUserAssertion: () => "minted",
      routeGate: { classifyRoute, routeRefusal },
      ...overrides,
    };
    return { auth, readSession, handles };
  }

  /** The real owners over stores that hold nothing; `present` adds Ada's program and activation. */
  async function programWorld(present: boolean, options: { failNames?: boolean } = {}) {
    const lifetimes = createProgramLifetimes({
      durable: { open: async () => null },
      marked: (id) => ids.ephemeral(id),
    });
    const ids = createProgramIds({
      lifetimes,
      durable: {
        open: async () => null,
        list: async () => {
          if (options.failNames === true) throw new Error("names unreadable");
          return [];
        },
        detachName: async () => undefined,
      },
      generation: {
        open: async () => undefined,
        mark: async () => {
          throw new Error("not asked");
        },
      },
    });
    const service = createProgramService({
      store: { open: async () => null } as never,
      ids,
      history: { accepted: () => null } as never,
      dependencies: async () => ({ dependsOn: () => false }),
    });
    const runner = createProgramGeneration({
      service,
      ids,
      generation: {
        open: async () => undefined,
        list: async () => [],
        interruptRunning: async () => [],
      } as never,
      // No run reaches a child here; a refused start still tells Helm its claim ended.
      sessions: () =>
        fakeProgramChild({
          hold: async () => {
            throw new Error("no run starts in this world");
          },
        }),
    });
    await runner.recover();
    const saver = createProgramSaver({
      queue: createSourceTargetQueueV1(),
      lifetimes,
      service,
      moveAuthoring: async () => undefined,
      saved: async () => undefined,
    });
    const questions = withOpenQuestions(
      createProgramQuestions({
        programExists: async () => true,
        ownerOf: (id) => ids.ownerOf(id as never),
        lower: resolveResultType,
        endEphemeral: () => undefined,
        isEphemeral: () => false,
        creatingConversation: async () => undefined,
        mintId: () => "question-1",
      }),
    );
    const activations = createProgramActivations({
      reconciler: {
        activationBasis: async ({ programId }: { programId: never }) => ({
          ok: false,
          diagnostics: [missingProgramDiagnostic(programId)],
        }),
        status: async () => null,
        observeChanges: () => () => undefined,
      } as never,
      programs: { open: async () => null, ended: async () => null } as never,
      history: {} as never,
      releases: { resolve: async () => ({ selector: {} }) } as never,
      host: {} as never,
    });
    // As the runtime does: question changes reach serving on the authoring event port.
    const events = createAuthoringEvents(() => undefined);
    questions.subscribe((change) => events.post({ kind: "program-question", change }));
    if (present && options.failNames !== true) {
      ids.marked(PRIVATE as never, {
        persistence: "durable",
        invocation: null,
        ownerUserId: "ada",
      });
      ids.bindName("report", PRIVATE as never);
      void questions
        .ask(
          { programId: PRIVATE, result: "number", placement: { name: "report" } },
          { sessionId: "chat", toolCallId: "held" },
        )
        .catch(() => undefined);
      await vi.waitFor(() =>
        expect(questions.questionOf("question-1")).toMatchObject({ programId: PRIVATE }),
      );
    }
    return {
      ids,
      events,
      lifetimes,
      questions,
      runner,
      saver,
      activations,
      program: activations,
      generation: runner,
      emitChange(programId: string, kind?: "streamed") {
        events.post({
          kind: "program",
          event: kind === undefined ? { programId } : { programId, kind },
        });
      },
      emitRun(programId: string) {
        events.post({
          kind: "program-generation",
          change: { programId, run: { runId: "mgr1_1", status: "running" } } as never,
        });
      },
      emitName(kind: "bound" | "freed", programId: string, ownerUserId: string | null) {
        events.post({
          kind: "program-name",
          change: { kind, name: "report", programId, ownerUserId },
        });
      },
    };
  }
  type World = Awaited<ReturnType<typeof programWorld>>;

  /**
   * A present program's ports throw if a refused caller reaches them. Without this a gateway with no
   * check would pass the comparison, since the ports hold nothing and answer absent themselves. An
   * activation route reaches the owner as the caller's own client, which never opened the
   * activation: the owner refuses it as unknown (the page's own activations: "refuses an activation
   * its page opened once its caller no longer reaches the program").
   */
  function refusedCallersStop(world: World): World {
    const stop = (): never => {
      throw new Error("a refused caller reached the port");
    };
    const { program, generation, saver, lifetimes } = world;
    return {
      ...world,
      program: {
        ...program,
        open: (request) => (request.programId === PRIVATE ? stop() : program.open(request)),
        status: (ids) => (ids.includes(PRIVATE) ? stop() : program.status(ids)),
      },
      generation: {
        ...generation,
        status: (request) => (request.programId === PRIVATE ? stop() : generation.status(request)),
        repair: (request) => (request.programId === PRIVATE ? stop() : generation.repair(request)),
        retry: (request) => (request.programId === PRIVATE ? stop() : generation.retry(request)),
        cancel: (request) => (request.programId === PRIVATE ? stop() : generation.cancel(request)),
      },
      saver: {
        ...saver,
        save: (request) => (request.programId === PRIVATE ? stop() : saver.save(request)),
      },
      lifetimes: {
        ...lifetimes,
        end: (programId, cause) =>
          programId === PRIVATE ? stop() : lifetimes.end(programId, cause),
      },
    };
  }

  /** A served release over `world`, and requests as a named user. */
  async function page(
    world: Pick<World, "ids" | "questions" | "saver" | "lifetimes" | "events"> & {
      readonly program: ProgramActivationOwnerV1;
      readonly generation: ProjectProgramGenerationPort;
    },
    auth: ReturnType<typeof reachAuth>["auth"],
    extra: Partial<NonNullable<Parameters<typeof harness>[7]>> = {},
  ) {
    const value = fixture(0);
    let minted = 0;
    const live = harness(
      [value],
      ORIGIN,
      undefined,
      undefined,
      undefined,
      undefined,
      () => world.program,
      {
        programGeneration: () => world.generation,
        programLifetimes: () => ({
          save: (request) => world.saver.save(request),
          end: (...args) => world.lifetimes.end(...args),
        }),
        programNames: () => world.ids,
        programQuestions: () => world.questions,
        events: world.events,
        programStyles: () => ({
          styles: async () => ({ ok: true, styles: STYLES }) as never,
        }),
        mintClientId: () => `pbc1_${String(++minted).repeat(32)}`,
        auth,
        ...extra,
      },
    );
    await live.served.reopen(value.request, { record: value.record });
    const cookie = (user?: string): Record<string, string> =>
      user === undefined ? {} : { cookie: `session=${user}` };
    const open = async (user?: string) => {
      const html = await (
        await live.gateway.handle(browserRequest("/", { headers: cookie(user) }))
      ).text();
      const browser = JSON.parse(
        /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)![1]!,
      ) as ProjectBrowserBootstrapV1;
      const snapshot = (await (
        await live.gateway.handle(
          clientRequest("/__karst/project/snapshot", browser.browserClientId),
        )
      ).json()) as { release: ProjectBrowserReleaseV1 };
      /** `as`: the session this page's client sends, `undefined` signed out; its own by default. */
      const post = (path: string, body: unknown, ...as: [string?]) =>
        live.gateway.handle(
          clientRequest(path, browser.browserClientId, {
            method: "POST",
            headers: {
              origin: ORIGIN,
              "content-type": "application/json",
              ...releaseHeaders(snapshot.release),
              [INTERPRETED_HAVE_HEADER_V1]: "none",
              ...cookie(as.length === 0 ? user : as[0]),
            },
            body: JSON.stringify(body),
          }),
        );
      return { browser, post, release: snapshot.release };
    };
    /** An open events stream as `user`, read up to the event naming `sentinel`. */
    const feed = async (user?: string) => {
      const { browser } = await open(user);
      const response = await live.gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.events, browser.browserClientId, {
          headers: { accept: "text/event-stream", ...cookie(user) },
        }),
      );
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      let text = "";
      return {
        /** Resolves once the stream ended, reading past whatever it still carries. */
        async ended() {
          while (!(await reader.read()).done);
        },
        async until(sentinel: string) {
          while (!text.includes(`"programId":"${sentinel}"`)) {
            const { value: chunk, done } = await reader.read();
            if (done) break;
            text += new TextDecoder().decode(chunk);
          }
          const events = [...text.matchAll(/event: program\ndata: (.+)\n/gu)]
            .map(([, data]) => JSON.parse(data!) as { kind: string; programId?: string })
            .filter((event) => event.programId?.startsWith("sentinel") !== true);
          text = "";
          return events.map((event) => event.kind);
        },
        close: () => reader.cancel(),
      };
    };
    return { open, feed, live };
  }

  const reachArgs = () => {
    const encoded = encodeTransportTuple([]);
    if (!encoded.ok) throw new Error("no arguments encode");
    return encoded.encoded;
  };
  const routes = (release: ProjectBrowserReleaseV1): readonly (readonly [string, unknown])[] => [
    [PROGRAM_PATHS_V1.open, { revision: 1, programId: PRIVATE }],
    [PROGRAM_PATHS_V1.openRevision, { revision: 1, programId: PRIVATE, revisionId: REVISION }],
    [PROGRAM_PATHS_V1.status, { revision: 1, programIds: [PRIVATE] }],
    [
      PROGRAM_PATHS_V1.call,
      {
        revision: 1,
        activationId: ACTIVATION,
        entryId: "server:save",
        encodedArgs: reachArgs(),
      },
    ],
    [PROGRAM_PATHS_V1.rebind, { revision: 1, activationId: ACTIVATION, successor: release }],
    [PROGRAM_PATHS_V1.update, { revision: 1, activationId: ACTIVATION }],
    [PROGRAM_PATHS_V1.updated, { revision: 1, activationId: ACTIVATION, revisionId: REVISION }],
    [PROGRAM_PATHS_V1.stream, { revision: 1, activationId: ACTIVATION }],
    [PROGRAM_PATHS_V1.release, { revision: 1, activationIds: [ACTIVATION] }],
    [PROGRAM_PATHS_V1.styles, { epochId: STYLES.epochId, classes: ["w-13"] }],
    [PROGRAM_GENERATION_PATHS_V1.resolveName, { revision: 1, name: "report" }],
    [PROGRAM_GENERATION_PATHS_V1.generation, { revision: 1, programId: PRIVATE }],
    [PROGRAM_GENERATION_PATHS_V1.repair, { revision: 1, programId: PRIVATE }],
    [
      PROGRAM_GENERATION_PATHS_V1.repair,
      { revision: 1, programId: PRIVATE, expectedHead: REVISION },
    ],
    [
      PROGRAM_GENERATION_PATHS_V1.helmRepair,
      { revision: 1, programId: PRIVATE, expectedHead: REVISION },
    ],
    [PROGRAM_GENERATION_PATHS_V1.retry, { revision: 1, programId: PRIVATE }],
    [
      PROGRAM_GENERATION_PATHS_V1.retry,
      { revision: 1, programId: PRIVATE, expectedHead: REVISION },
    ],
    [PROGRAM_GENERATION_PATHS_V1.cancel, { revision: 1, programId: PRIVATE }],
    [PROGRAM_GENERATION_PATHS_V1.save, { revision: 1, programId: PRIVATE, expectedHead: REVISION }],
    [PROGRAM_GENERATION_PATHS_V1.release, { revision: 1, programId: PRIVATE }],
    [`${QUESTION}/submit`, { mountId: "m", encodedValue: "1" }],
    [`${QUESTION}/cancel`, { mountId: "m" }],
    [
      `${QUESTION}/fail`,
      {
        mountId: "m",
        diagnostic: {
          code: "KST_QUESTION_FORM_FAILED",
          fault: "user",
          message: "failed",
          repair: { id: "repair-question-form", params: {} },
        },
      },
    ],
  ];

  it.each([
    ["a signed-out caller", undefined],
    ["another member", "cid"],
    ["an author", "bob"],
  ])("answers %s exactly as an absent program, on every route", async (_name, user) => {
    const answers = async (present: boolean) => {
      const world = await programWorld(present);
      const { auth } = reachAuth();
      const served = present ? refusedCallersStop(world) : world;
      const { post, release } = await (await page(served, auth)).open(user);
      const answered: unknown[] = [];
      for (const [path, body] of routes(release)) {
        const response = await post(path, body);
        answered.push([
          path,
          response.status,
          response.headers.get("content-type"),
          await response.text(),
        ]);
      }
      world.questions.close();
      return answered;
    };
    const absent = await answers(false);
    expect(await answers(true)).toEqual(absent);
    // A request the route refuses as malformed would prove nothing.
    expect(absent.filter((row) => (row as unknown[])[1] === 400)).toEqual([]);
    if (user === "bob") {
      const rows = new Map(
        absent.map((row) => {
          const [path, status, , text] = row as [string, number, string, string];
          return [path, [status, /"code":"(KST_[A-Z0-9_]+)"/u.exec(text)?.[1]]];
        }),
      );
      expect(rows.get(PROGRAM_PATHS_V1.open)).toEqual([409, "KST_PROGRAM_HEAD_CONFLICT"]);
      expect(rows.get(PROGRAM_PATHS_V1.update)).toEqual([409, "KST_PROGRAM_DISPATCH_REFUSED"]);
      expect(rows.get(PROGRAM_GENERATION_PATHS_V1.repair)).toEqual([
        409,
        "KST_PROGRAM_HEAD_CONFLICT",
      ]);
      expect(rows.get(PROGRAM_GENERATION_PATHS_V1.save)).toEqual([
        409,
        "KST_PROGRAM_HEAD_CONFLICT",
      ]);
      expect(rows.get(PROGRAM_GENERATION_PATHS_V1.release)).toEqual([
        409,
        "KST_PROGRAM_HEAD_CONFLICT",
      ]);
      expect(rows.get(`${QUESTION}/submit`)).toEqual([200, "KST_QUESTION_CLOSED"]);
    }
  });

  /** `program` whose open of the private program issues {@link ACTIVATION}, as an eligible one would. */
  const opensPrivate = (program: ProgramActivationOwnerV1): ProgramActivationOwnerV1 => ({
    ...program,
    open: async (request) =>
      request.programId === PRIVATE
        ? {
            ok: true,
            activationId: ACTIVATION,
            revisionId: REVISION,
            successor: new TextEncoder().encode("{}"),
            styleCandidates: [],
          }
        : program.open(request),
  });

  it("gives the owner their program by id, by activation and by question", async () => {
    const world = await programWorld(true);
    const acting: string[] = [];
    const program: ProgramActivationOwnerV1 = {
      ...opensPrivate(world.program),
      update: async (request) => {
        acting.push(request.browserClientId);
        return world.program.update(request);
      },
    };
    const statuses: (readonly string[])[] = [];
    const reads: string[] = [];
    const { open } = await page(
      {
        ...world,
        program: {
          ...program,
          status: async (ids) => {
            statuses.push(ids);
            return [];
          },
        },
        generation: {
          ...world.generation,
          status: async (request) => {
            reads.push(request.programId);
            return world.generation.status(request);
          },
        },
      },
      reachAuth().auth,
    );
    const ada = await open("ada");
    expect(
      (await ada.post(PROGRAM_PATHS_V1.open, { revision: 1, programId: PRIVATE })).status,
    ).toBe(200);
    await ada.post(PROGRAM_PATHS_V1.update, { revision: 1, activationId: ACTIVATION });
    expect(acting).toEqual([ada.browser.browserClientId]);
    await ada.post(PROGRAM_PATHS_V1.status, { revision: 1, programIds: [PRIVATE, "project-one"] });
    expect(statuses).toEqual([[PRIVATE, "project-one"]]);
    await ada.post(PROGRAM_GENERATION_PATHS_V1.generation, { revision: 1, programId: PRIVATE });
    expect(reads).toEqual([PRIVATE]);
    expect(world.questions.questionOf("question-1")).toMatchObject({ programId: PRIVATE });
    const cancelled = await ada.post(`${QUESTION}/cancel`, { mountId: "m" });
    expect(await cancelled.json()).toEqual({ ok: true });
    expect(world.questions.questionOf("question-1")).toBeUndefined();
    world.questions.close();
  });

  it("refuses an activation its page opened once its caller no longer reaches the program", async () => {
    const world = await programWorld(true);
    const acting: string[] = [];
    const { open } = await page(
      {
        ...world,
        program: {
          ...opensPrivate(world.program),
          update: async (request) => {
            acting.push(request.browserClientId);
            return world.program.update(request);
          },
        },
      },
      reachAuth().auth,
    );
    const ada = await open("ada");
    await ada.post(PROGRAM_PATHS_V1.open, { revision: 1, programId: PRIVATE });
    // The same page signed out: its activation of Ada's program acts as no client.
    await ada.post(PROGRAM_PATHS_V1.update, { revision: 1, activationId: ACTIVATION }, undefined);
    await ada.post(PROGRAM_PATHS_V1.update, { revision: 1, activationId: ACTIVATION });
    expect(acting).toEqual(["", ada.browser.browserClientId]);
    world.questions.close();
  });

  it("hands another client's activation to the owner as this client, which refuses it", async () => {
    const world = await programWorld(true);
    const acting: [string, string][] = [];
    const { open } = await page(
      {
        ...world,
        program: {
          ...opensPrivate(world.program),
          call: async (request) => {
            acting.push(["call", request.browserClientId]);
            return world.program.call(request);
          },
          update: async (request) => {
            acting.push(["update", request.browserClientId]);
            return world.program.update(request);
          },
          release: async (request) => {
            acting.push(["release", request.browserClientId]);
            expect(request.activationIds).toEqual([ACTIVATION]);
            return world.program.release(request);
          },
        },
      },
      reachAuth().auth,
    );
    const ada = await open("ada");
    expect(
      (await ada.post(PROGRAM_PATHS_V1.open, { revision: 1, programId: PRIVATE })).status,
    ).toBe(200);
    const cid = await open("cid");
    const refused = async (path: string, body: unknown) => {
      const response = await cid.post(path, body);
      expect([
        response.status,
        /"code":"(KST_[A-Z0-9_]+)"/u.exec(await response.text())?.[1],
      ]).toEqual([409, "KST_PROGRAM_DISPATCH_REFUSED"]);
    };
    await refused(PROGRAM_PATHS_V1.call, {
      revision: 1,
      activationId: ACTIVATION,
      entryId: "server:save",
      encodedArgs: reachArgs(),
    });
    await refused(PROGRAM_PATHS_V1.update, { revision: 1, activationId: ACTIVATION });
    expect(
      (await cid.post(PROGRAM_PATHS_V1.release, { revision: 1, activationIds: [ACTIVATION] }))
        .status,
    ).toBe(200);
    const id = cid.browser.browserClientId;
    expect(acting).toEqual([
      ["call", id],
      ["update", id],
      ["release", id],
    ]);
    world.questions.close();
  });

  it("drops a refused caller's status rows and releases only what they reach", async () => {
    const world = await programWorld(true);
    const released: (readonly string[])[] = [];
    const statuses: (readonly string[])[] = [];
    const { open } = await page(
      {
        ...world,
        program: {
          ...opensPrivate(world.program),
          release: async (request) => void released.push(request.activationIds),
          status: async (ids) => {
            statuses.push(ids);
            return [];
          },
        },
      },
      reachAuth().auth,
    );
    const cid = await open("cid");
    await cid.post(PROGRAM_PATHS_V1.status, { revision: 1, programIds: [PRIVATE, "project-one"] });
    expect(statuses).toEqual([["project-one"]]);
    // Ada's page signed out releases only what it still reaches.
    const ada = await open("ada");
    await ada.post(PROGRAM_PATHS_V1.open, { revision: 1, programId: PRIVATE });
    await ada.post(
      PROGRAM_PATHS_V1.release,
      { revision: 1, activationIds: [ACTIVATION, "other"] },
      undefined,
    );
    expect(released).toEqual([["other"]]);
    world.questions.close();
  });

  it("reads no session for a project program's activation, and reads the caller once on a private one", async () => {
    const world = await programWorld(true);
    const { auth, readSession } = reachAuth();
    const { open } = await page(world, auth);
    const member = await open("cid");
    readSession.mockClear();
    await member.post(PROGRAM_PATHS_V1.status, { revision: 1, programIds: ["project-one"] });
    await member.post(PROGRAM_PATHS_V1.open, { revision: 1, programId: "project-one" });
    await member.post(PROGRAM_PATHS_V1.update, { revision: 1, activationId: "unknown" });
    expect(readSession).not.toHaveBeenCalled();
    await member.post(PROGRAM_PATHS_V1.status, { revision: 1, programIds: [PRIVATE] });
    expect(readSession).toHaveBeenCalledTimes(1);
    // An author route carries who the caller is to authoring: one read per request.
    await member.post(PROGRAM_GENERATION_PATHS_V1.generation, {
      revision: 1,
      programId: "project-one",
    });
    expect(readSession).toHaveBeenCalledTimes(2);
    world.questions.close();
  });

  it("lets an author see a no-role account's source in the workspace while the routes answer absent", async () => {
    const world = await programWorld(true);
    const programs = vi.fn(async () => ({ revision: 1, kind: "programs", programs: [PRIVATE] }));
    const { open } = await page(world, reachAuth().auth, {
      programWorkspace: () => ({ programs }) as unknown as ProgramWorkspacePort,
    });
    const bob = await open("bob");
    const listed = await bob.post(PROGRAM_WORKSPACE_PATHS_V1.programs, { revision: 1 });
    expect(listed.status).toBe(200);
    expect(programs).toHaveBeenCalledOnce();
    const opened = await bob.post(PROGRAM_PATHS_V1.open, { revision: 1, programId: PRIVATE });
    expect(await opened.json()).toMatchObject({
      diagnostics: [{ code: "KST_PROGRAM_HEAD_CONFLICT" }],
    });
    world.questions.close();
  });

  describe("generate and the write rule", () => {
    const asked = { revision: 1, prompt: "a notes tool" };
    async function generating() {
      const world = await programWorld(true);
      const generate = vi.fn(async () => ({ ok: true as const, programId: "x", runId: "mgr1_1" }));
      const repair = vi.fn(async () => ({ ok: true as const, programId: "x", runId: "mgr1_1" }));
      const { open } = await page(
        { ...world, generation: { ...world.generation, generate, repair } as never },
        reachAuth().auth,
      );
      return { world, generate, repair, open };
    }

    it("refuses a no-role account naming an ID they do not own, whoever made it", async () => {
      const { world, generate, repair, open } = await generating();
      const cid = await open("cid");
      for (const programId of ["never-made", "a-project-program", PRIVATE]) {
        for (const [path, body] of [
          [PROGRAM_GENERATION_PATHS_V1.generate, { ...asked, programId }],
          [PROGRAM_GENERATION_PATHS_V1.repair, { revision: 1, programId }],
        ] as const) {
          const answered = await cid.post(path, body);
          expect(answered.status).toBe(409);
          expect(await answered.json()).toMatchObject({
            kind: "refused",
            programId,
            diagnostic: {
              code: "KST_PROGRAM_HEAD_CONFLICT",
              repair: { params: { reason: "missing", programId } },
            },
            run: null,
          });
        }
      }
      expect(generate).not.toHaveBeenCalled();
      expect(repair).not.toHaveBeenCalled();
      world.questions.close();
    });

    it("lets an owner continue their own, and an author a project program, naming no owner", async () => {
      const { world, generate, repair, open } = await generating();
      const ada = await open("ada");
      const bob = await open("bob");
      expect(
        (await ada.post(PROGRAM_GENERATION_PATHS_V1.generate, { ...asked, programId: PRIVATE }))
          .status,
      ).toBe(200);
      expect(
        (await bob.post(PROGRAM_GENERATION_PATHS_V1.generate, { ...asked, programId: "shared" }))
          .status,
      ).toBe(200);
      const calls = generate.mock.calls as unknown as [Record<string, unknown>][];
      expect(calls.map(([request]) => request.startedByUserId)).toEqual(["ada", "bob"]);
      for (const [request] of calls) expect(request).not.toHaveProperty("ownerUserId");
      expect(
        (await ada.post(PROGRAM_GENERATION_PATHS_V1.repair, { revision: 1, programId: PRIVATE }))
          .status,
      ).toBe(200);
      expect(repair).toHaveBeenCalledOnce();
      world.questions.close();
    });

    it("creates a no-role account's own by name, needing no reach check", async () => {
      const { world, generate, open } = await generating();
      const cid = await open("cid");
      const body = { ...asked, name: "report" };
      expect((await cid.post(PROGRAM_GENERATION_PATHS_V1.generate, body)).status).toBe(200);
      expect(generate.mock.calls).toEqual([
        [expect.objectContaining({ ownerUserId: "cid", name: "report" })],
      ]);
      world.questions.close();
    });

    it("keeps answering a signed-out generate KST_SIGN_IN_REQUIRED", async () => {
      const { world, generate, open } = await generating();
      const anonymous = await open();
      const answered = await anonymous.post(PROGRAM_GENERATION_PATHS_V1.generate, asked);
      expect(answered.status).toBe(401);
      expect(await answered.json()).toMatchObject({ code: "KST_SIGN_IN_REQUIRED" });
      expect(generate).not.toHaveBeenCalled();
      world.questions.close();
    });

    it("refuses a no-role account's answer to a project question, and an author's to a no-role account's", async () => {
      const world = await programWorld(false);
      world.ids.marked("project-form" as never, { persistence: "durable", invocation: null });
      void world.questions
        .ask(
          { programId: "project-form", result: "number" },
          { sessionId: "chat", toolCallId: "held" },
        )
        .catch(() => undefined);
      await vi.waitFor(() =>
        expect(world.questions.questionOf("question-1")).toMatchObject({
          programId: "project-form",
        }),
      );
      const { open } = await page(world, reachAuth().auth);
      const body = { mountId: "m" };
      const refused = await (await open("cid")).post(`${QUESTION}/cancel`, body);
      expect(await refused.json()).toMatchObject({
        ok: false,
        diagnostic: { code: "KST_QUESTION_CLOSED" },
      });
      expect(world.questions.questionOf("question-1")).toMatchObject({ programId: "project-form" });
      const answered = await (await open("bob")).post(`${QUESTION}/cancel`, body);
      expect(await answered.json()).toEqual({ ok: true });
      world.questions.close();
    });
  });

  it("lets only who writes a choices question's recorded conversation owner answer it; anyone else gets KST_QUESTION_CLOSED", async () => {
    const world = await programWorld(false);
    // The asker records the owner; the answer route reads no Helm.
    const owners: Readonly<Record<string, string | null>> = {
      "ada-chat": "ada",
      "project-chat": null,
    };
    const { open } = await page(world, reachAuth().auth);
    const asked = { questions: [{ question: "Which direction?" }] };
    // One page per user: the harness mints a bounded number of client ids.
    const pages = new Map<string, Awaited<ReturnType<typeof open>>>();
    const pageOf = async (user: string) => {
      if (!pages.has(user)) pages.set(user, await open(user));
      return pages.get(user)!;
    };
    const skip = async (user: string) =>
      (await (await pageOf(user)).post(`${QUESTION}/skip`, { mountId: "m" })).json();
    // Reach is checked before the answer is decoded, so any codec text is refused alike.
    const refusedReplies = async (user: string) => [
      await skip(user),
      await (
        await (await pageOf(user)).post(`${QUESTION}/submit`, { mountId: "m", encodedValue: "1" })
      ).json(),
    ];
    for (const [conversation, refused, answers] of [
      ["ada-chat", ["cid", "bob", "olga"], "ada"],
      ["project-chat", ["ada", "cid"], "bob"],
    ] as const) {
      const held = world.questions.askChoices(asked, {
        sessionId: conversation,
        toolCallId: "held",
        conversationOwner: owners[conversation] ?? null,
      });
      await vi.waitFor(() => expect(world.questions.questionOf("question-1")).toBeDefined());
      for (const user of refused) {
        for (const reply of await refusedReplies(user))
          expect(reply).toMatchObject({
            ok: false,
            closed: true,
            diagnostic: { code: "KST_QUESTION_CLOSED" },
          });
      }
      expect(world.questions.questionOf("question-1")).toMatchObject({ sessionId: conversation });
      expect(await skip(answers)).toEqual({ ok: true });
      expect(await held).toEqual({ status: "skipped" });
    }
    world.questions.close();
  });

  describe("the feed", () => {
    it("gives an event to every other feed when one feed's listener throws", async () => {
      const world = await programWorld(true);
      let failNext = false;
      const ids = {
        ...world.ids,
        ownerOf: (programId: Parameters<World["ids"]["ownerOf"]>[0]) => {
          if (failNext) {
            failNext = false;
            throw new Error("owner read failed");
          }
          return world.ids.ownerOf(programId);
        },
      };
      const { feed } = await page({ ...world, ids }, reachAuth().auth);
      const ada = await feed("ada");
      const bob = await feed("bob");
      failNext = true;
      world.emitChange("project-form");
      world.emitChange("sentinel");
      // Ada's feed listens first and throws on the first event; Bob's still gets it.
      expect(await ada.until("sentinel")).toEqual([]);
      expect(await bob.until("sentinel")).toEqual(["program-changed"]);
      await ada.close();
      await bob.close();
      world.questions.close();
    });

    const privateTraffic = (world: World) => {
      world.emitChange(PRIVATE);
      world.emitChange(PRIVATE, "streamed");
      world.emitRun(PRIVATE);
      world.emitName("bound", PRIVATE, "ada");
      world.emitName("freed", PRIVATE, "ada");
    };

    it("names a private program only to its owner and authors, and a question only to who can answer", async () => {
      const world = await programWorld(true);
      world.questions.close();
      const questions = withOpenQuestions(
        createProgramQuestions({
          programExists: async () => true,
          ownerOf: (id) => world.ids.ownerOf(id as never),
          lower: resolveResultType,
          endEphemeral: () => undefined,
          isEphemeral: () => false,
          creatingConversation: async () => undefined,
        }),
      );
      questions.subscribe((change) => world.events.post({ kind: "program-question", change }));
      const { feed } = await page({ ...world, questions }, reachAuth().auth);
      const feeds = {
        anonymous: await feed(),
        ada: await feed("ada"),
        cid: await feed("cid"),
        bob: await feed("bob"),
      };
      world.ids.marked("project-form" as never, { persistence: "durable", invocation: null });
      const placed = (programId: string, name: string, toolCallId: string) =>
        void questions
          .ask(
            { programId, result: "number", placement: { name } },
            { sessionId: "chat", toolCallId },
          )
          .catch(() => undefined);
      privateTraffic(world);
      placed(PRIVATE, "private-form", "a");
      placed("project-form", "public-form", "b");
      await vi.waitFor(() => expect(questions.open("chat")).toHaveLength(2));
      world.emitChange("project-form");
      world.emitChange("sentinel");
      const CHANGES = [
        "program-changed",
        "program-streamed",
        "program-generation-changed",
        "program-name-bound",
        "program-name-freed",
      ];
      expect(await feeds.anonymous.until("sentinel")).toEqual(["program-changed"]);
      expect(await feeds.cid.until("sentinel")).toEqual(["program-changed"]);
      expect(await feeds.ada.until("sentinel")).toEqual([
        ...CHANGES,
        "program-question-opened",
        "program-changed",
      ]);
      expect(await feeds.bob.until("sentinel")).toEqual([
        ...CHANGES,
        "program-question-opened",
        "program-changed",
      ]);
      for (const open of Object.values(feeds)) await open.close();
      questions.close();
    });

    it("answers a session or role fault at open as identity routes do, with no stream", async () => {
      const world = await programWorld(false);
      const fault = {
        kind: "fault" as const,
        response: Response.json({ code: "KST_ACCOUNT_STORE_UNAVAILABLE" }, { status: 503 }),
      };
      const { auth, readSession } = reachAuth();
      const { open, live } = await page(world, auth);
      const { browser } = await open();
      readSession.mockResolvedValueOnce(fault as never);
      const response = await live.gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.events, browser.browserClientId, {
          headers: { accept: "text/event-stream", cookie: "session=ada" },
        }),
      );
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ code: "KST_ACCOUNT_STORE_UNAVAILABLE" });
      world.questions.close();
    });

    it("updates an open feed in place on a sign-out and a role change, with no reconnect", async () => {
      const world = await programWorld(true);
      const { auth, handles } = reachAuth();
      const { feed, live } = await page(world, auth);
      await live.gateway.handle(
        browserRequest("/__karst/auth/get-session", { headers: { origin: ORIGIN } }),
      );
      const ada = await feed("ada");
      const adaElsewhere = await feed("ada2");
      const bob = await feed("bob");
      const cid = await feed("cid");

      // Before: another session's end changes nothing for this stream.
      await handles.close!({ userId: "ada", sessions: { only: "s-other" } });
      world.emitChange(PRIVATE);
      world.emitChange("sentinel");
      expect(await ada.until("sentinel")).toEqual(["program-changed"]);
      expect(await adaElsewhere.until("sentinel")).toEqual(["program-changed"]);
      expect(await bob.until("sentinel")).toEqual(["program-changed"]);
      expect(await cid.until("sentinel")).toEqual([]);

      // Ada signs out on one device; Bob becomes a no-role account and Cid an author.
      await handles.close!({ userId: "ada", sessions: { only: "s-ada" } });
      await handles.close!({ userId: "bob", sessions: "all" }, null);
      await handles.close!({ userId: "cid", sessions: "all" }, "author");
      world.emitChange(PRIVATE);
      world.emitChange("sentinel-2");
      expect(await ada.until("sentinel-2")).toEqual([]);
      expect(await adaElsewhere.until("sentinel-2")).toEqual(["program-changed"]);
      expect(await bob.until("sentinel-2")).toEqual([]);
      expect(await cid.until("sentinel-2")).toEqual(["program-changed"]);
      for (const open of [ada, adaElsewhere, bob, cid]) await open.close();
      world.questions.close();
    });

    describe("at its session's expiry", () => {
      /** Sessions expire `expiresInMs` from each read, until a test extends them. */
      function expiring(expiresInMs: number) {
        const reach = reachAuth();
        const lifetime = { ms: expiresInMs };
        const read = reach.readSession.getMockImplementation()!;
        reach.readSession.mockImplementation(async (headers: Headers) => {
          const session = await read(headers);
          return session === null ? null : { ...session, expiresAt: Date.now() + lifetime.ms };
        });
        return { ...reach, lifetime };
      }
      const settleTimers = () => new Promise((resolve) => setTimeout(resolve, 40));

      it("ends the stream, and the reconnect reads the session fresh: extended, it keeps its programs", async () => {
        const world = await programWorld(true);
        const { auth, lifetime } = expiring(30);
        const { feed } = await page(world, auth);
        const before = await feed("ada");
        const anonymous = await feed();
        lifetime.ms = 3_600_000;
        await before.ended();
        // The same person's new stream outlives the old expiry, and a signed-out one never had one.
        const after = await feed("ada");
        await settleTimers();
        world.emitChange(PRIVATE);
        world.emitChange("sentinel");
        expect(await after.until("sentinel")).toEqual(["program-changed"]);
        expect(await anonymous.until("sentinel")).toEqual([]);
        await after.close();
        await anonymous.close();
        world.questions.close();
      });

      it("a session truly expired reconnects as signed out", async () => {
        const world = await programWorld(true);
        const { auth, readSession } = expiring(30);
        const { feed } = await page(world, auth);
        const ada = await feed("ada");
        await ada.ended();
        readSession.mockResolvedValue(null);
        const again = await feed("ada");
        world.emitChange(PRIVATE);
        world.emitChange("sentinel");
        expect(await again.until("sentinel")).toEqual([]);
        await again.close();
        world.questions.close();
      });

      it("leaves a viewer signed out in place open past the old expiry, and a role change still ends", async () => {
        const world = await programWorld(true);
        const { auth, handles, lifetime } = expiring(60);
        const { feed, live } = await page(world, auth);
        await live.gateway.handle(
          browserRequest("/__karst/auth/get-session", { headers: { origin: ORIGIN } }),
        );
        const signedOut = await feed("ada");
        const demoted = await feed("bob");
        lifetime.ms = 3_600_000;
        await handles.close!({ userId: "ada", sessions: "all" });
        await handles.close!({ userId: "bob", sessions: "all" }, null);
        await demoted.ended();
        world.emitChange(PRIVATE);
        world.emitChange("sentinel");
        expect(await signedOut.until("sentinel")).toEqual([]);
        await signedOut.close();
        world.questions.close();
      });

      it("treats an expiry past the longest timer as far, not as now", async () => {
        const world = await programWorld(true);
        const { auth } = expiring(2 ** 33);
        const { feed } = await page(world, auth);
        const ada = await feed("ada");
        await settleTimers();
        world.emitChange(PRIVATE);
        world.emitChange("sentinel");
        expect(await ada.until("sentinel")).toEqual(["program-changed"]);
        await ada.close();
        world.questions.close();
      });

      it("holds a timer only for a signed-in stream, cleared on every way it ends", async () => {
        const world = await programWorld(true);
        // Client ends run on their own clock, so every long `setTimeout` is a stream's expiry.
        const { feed } = await page(world, reachAuth().auth, { clock: controlledClock() });
        const armed: unknown[] = [];
        const cleared: unknown[] = [];
        const realSet = globalThis.setTimeout;
        const realClear = globalThis.clearTimeout;
        const set = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
          handler: () => void,
          ms?: number,
        ) => {
          const timer = realSet(handler, ms);
          if (ms !== undefined && ms > 60_000) armed.push(timer);
          return timer;
        }) as typeof setTimeout);
        const clear = vi.spyOn(globalThis, "clearTimeout").mockImplementation(((timer) => {
          cleared.push(timer);
          realClear(timer);
        }) as typeof clearTimeout);
        try {
          const anonymous = await feed();
          expect(armed).toEqual([]);
          const ada = await feed("ada");
          expect(armed).toHaveLength(1);
          await ada.close();
          await settleTimers();
          expect(cleared).toContain(armed[0]);
          await anonymous.close();
          armed.length = 0;
          const off = await page(await programWorld(true), undefined as never, {
            clock: controlledClock(),
          });
          const openOff = await off.feed("ada");
          expect(armed).toEqual([]);
          await openOff.close();
        } finally {
          set.mockRestore();
          clear.mockRestore();
        }
        world.questions.close();
      });
    });

    it("refuses a feed whose client ended while the route read who it is", async () => {
      const world = await programWorld(true);
      const reach = reachAuth();
      const clock = controlledClock();
      const { open, live } = await page(world, reach.auth, { clock, clientGraceMs: 1_000 });
      const { browser } = await open("ada");
      const read = reach.readSession.getMockImplementation()!;
      let asked!: () => void;
      const reading = new Promise<void>((resolve) => {
        asked = resolve;
      });
      let answer!: () => void;
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      reach.readSession.mockImplementation(async (headers: Headers) => {
        if (headers.get("accept") === "text/event-stream") {
          asked();
          await answered;
        }
        return read(headers);
      });
      const pending = live.gateway.handle(
        clientRequest(PROJECT_BROWSER_PATHS_V1.events, browser.browserClientId, {
          headers: { accept: "text/event-stream", cookie: "session=ada" },
        }),
      );
      await reading;
      // The grace ends the client while its feed request waits on the session read.
      clock.advance(1_000);
      answer();
      const response = await pending;
      expect(live.gateway.feedClients().size).toBe(0);
      expect(response.status).toBe(403);
      expect(await response.text()).toBe("project-client-refused");
      world.questions.close();
    });

    it("counts an expired subscriber as anonymous at send time", async () => {
      const world = await programWorld(true);
      const { feed } = await page(world, reachAuth().auth);
      const ada = await feed("ada");
      world.emitChange(PRIVATE);
      world.emitChange("sentinel");
      expect(await ada.until("sentinel")).toEqual(["program-changed"]);
      const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2 * 3_600_000);
      try {
        world.emitChange(PRIVATE);
        world.emitChange("sentinel-2");
        expect(await ada.until("sentinel-2")).toEqual([]);
      } finally {
        later.mockRestore();
      }
      await ada.close();
      world.questions.close();
    });
  });

  it("gives a project question to an author alone, on resolve-name", async () => {
    const world = await programWorld(false);
    world.ids.marked("project-form" as never, { persistence: "durable", invocation: null });
    world.ids.bindName("report", "project-form" as never);
    void world.questions
      .ask(
        { programId: "project-form", result: "number", placement: { name: "report" } },
        { sessionId: "chat", toolCallId: "held" },
      )
      .catch(() => undefined);
    await vi.waitFor(() =>
      expect(world.questions.questionOf("question-1")).toMatchObject({ programId: "project-form" }),
    );
    const { open } = await page(world, reachAuth().auth);
    const asked = { revision: 1, name: "report" };
    const resolved = async (user?: string) =>
      (await (await open(user)).post(PROGRAM_GENERATION_PATHS_V1.resolveName, asked)).json();
    for (const user of [undefined, "cid"]) {
      const answer = await resolved(user);
      expect(answer).toMatchObject({ programId: "project-form" });
      expect(answer).not.toHaveProperty("question");
    }
    expect(await resolved("bob")).toMatchObject({ question: { programId: "project-form" } });
    world.questions.close();
  });

  it("fails closed while owners were not rebuilt, as its unavailable answer", async () => {
    const world = await programWorld(true, { failNames: true });
    expect(world.ids.recovered()).toBe(true);
    expect(world.ids.ownersKnown()).toBe(false);
    const { open, feed, live } = await page(world, reachAuth().auth);
    const documentAnswer = await live.gateway.handle(browserRequest("/"));
    expect(documentAnswer.status).toBe(200);
    const ada = await open("ada");
    for (const [path, body] of [
      [PROGRAM_PATHS_V1.open, { revision: 1, programId: PRIVATE }],
      [PROGRAM_PATHS_V1.status, { revision: 1, programIds: ["project-one"] }],
      [PROGRAM_GENERATION_PATHS_V1.generation, { revision: 1, programId: PRIVATE }],
      [PROGRAM_GENERATION_PATHS_V1.resolveName, { revision: 1, name: "report" }],
      [PROGRAM_GENERATION_PATHS_V1.reset, { revision: 1, name: "report" }],
      [PROGRAM_GENERATION_PATHS_V1.repair, { revision: 1, programId: PRIVATE }],
    ] as const) {
      const answered = await ada.post(path, body);
      expect([path, answered.status, await answered.text()]).toEqual([
        path,
        503,
        "project-program-unavailable",
      ]);
    }
    // The runner holds a create's refusal, coded with the fault that caused it.
    const created = await ada.post(PROGRAM_GENERATION_PATHS_V1.generate, {
      revision: 1,
      prompt: "a notes tool",
      name: "fresh",
    });
    expect(await created.json()).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_PROGRAM_GENERATION_REFUSED",
        repair: { params: { reason: "generation-unavailable" } },
      },
    });
    const page_ = await feed("bob");
    world.emitChange(PRIVATE);
    world.emitChange("project-one");
    await Promise.race([
      page_.until("project-one").then(() => expect.unreachable("the feed named a program")),
      new Promise((resolve) => setTimeout(resolve, 50)),
    ]);
    await page_.close();
    world.questions.close();
  });

  it("with auth disabled reads no session and no owner, and every route reaches its port", async () => {
    const world = await programWorld(false);
    const refuseRead = () => {
      throw new Error("auth disabled reads no owner");
    };
    const update = vi.fn(world.program.update);
    const value = fixture(0);
    const live = harness(
      [value],
      ORIGIN,
      undefined,
      undefined,
      undefined,
      undefined,
      () => ({ ...world.program, update }),
      {
        programGeneration: () => world.generation,
        programNames: () => ({ ...world.ids, ownerOf: refuseRead, ownersKnown: refuseRead }),
        events: world.events,
      },
    );
    await live.served.reopen(value.request, { record: value.record });
    const browser = await bootstrap(live.gateway);
    const snapshot = (await (
      await live.gateway.handle(clientRequest("/__karst/project/snapshot", browser.browserClientId))
    ).json()) as { release: ProjectBrowserReleaseV1 };
    const events = await live.gateway.handle(
      clientRequest(PROJECT_BROWSER_PATHS_V1.events, browser.browserClientId, {
        headers: { accept: "text/event-stream" },
      }),
    );
    expect(events.status).toBe(200);
    const reader = events.body!.getReader();
    const post = (path: string, body: unknown) =>
      live.gateway.handle(
        clientRequest(path, browser.browserClientId, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "content-type": "application/json",
            ...releaseHeaders(snapshot.release),
            [INTERPRETED_HAVE_HEADER_V1]: "none",
          },
          body: JSON.stringify(body),
        }),
      );
    await post(PROGRAM_PATHS_V1.update, { revision: 1, activationId: ACTIVATION });
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ browserClientId: browser.browserClientId }),
    );
    const status = await post(PROGRAM_GENERATION_PATHS_V1.generation, {
      revision: 1,
      programId: "anything",
    });
    expect(status.status).toBe(200);
    world.emitChange("anything");
    let text = "";
    while (!text.includes("anything")) {
      const { value: chunk } = await reader.read();
      text += new TextDecoder().decode(chunk);
    }
    await reader.cancel();
    world.questions.close();
  });
});
