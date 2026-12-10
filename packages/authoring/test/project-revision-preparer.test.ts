import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkSinkV1 } from "@karst/crypto/work";
import { restoredProjectAnalysisPartsV1 } from "../src/project-analysis-parts.js";

/**
 * Every TypeScript parse, by module path. Normalization parses under canonical file names
 * (`module.ts`, `module.tsx`, `/__karst_*` probes); its parses are recorded by the module path it
 * reports for each one (`normalizeProjectModulesForColdDerivation` below), other parses by name.
 */
const PARSED_PATHS = vi.hoisted(() => [] as string[]);
const NORMALIZATION_PARSE_NAME = vi.hoisted(() => /^(?:module\.tsx?|\/__karst_.*)$/u);
const PREPROCESSED_SOURCES = vi.hoisted(() => [] as string[]);
const SCANNED_SOURCES = vi.hoisted(() => [] as string[]);
vi.mock("@typescript/typescript6", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@typescript/typescript6")>();
  const compiler = new Proxy((actual as unknown as { readonly default: typeof actual }).default, {
    get(target, property, receiver) {
      if (property === "preProcessFile")
        return (...args: Parameters<typeof target.preProcessFile>) => {
          PREPROCESSED_SOURCES.push(args[0]);
          return target.preProcessFile(...args);
        };
      if (property === "createScanner")
        return (...args: Parameters<typeof target.createScanner>) => {
          SCANNED_SOURCES.push(args[3] ?? "");
          return target.createScanner(...args);
        };
      if (property !== "createSourceFile") return Reflect.get(target, property, receiver);
      return (...args: Parameters<typeof target.createSourceFile>) => {
        if (!NORMALIZATION_PARSE_NAME.test(args[0])) PARSED_PATHS.push(args[0]);
        return target.createSourceFile(...args);
      };
    },
  });
  return { ...actual, default: compiler };
});
/** Test-only print fault: append a declaration once, so the printed bytes reparse to another form. */
const PRINT_FAULT = vi.hoisted(() => ({
  append: null as string | null,
  drop: null as string | null,
}));
/** Test-only invariant failure of every bounded (warm) derivation that normalizes `path`. */
const BOUNDED_FAULT = vi.hoisted(() => ({ path: null as string | null, thrown: 0 }));
/** Route-directory work: module route facts and project inventory derivations. */
const FILE_ROUTE_TRACE = vi.hoisted(() => ({ moduleFacts: 0, inventories: 0 }));
vi.mock("@karst/nf-transform", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@karst/nf-transform")>();
  return {
    ...actual,
    fileRouteModuleFactsV1(...args: Parameters<typeof actual.fileRouteModuleFactsV1>) {
      FILE_ROUTE_TRACE.moduleFacts += 1;
      return actual.fileRouteModuleFactsV1(...args);
    },
    fileRouteInventoryV1(...args: Parameters<typeof actual.fileRouteInventoryV1>) {
      FILE_ROUTE_TRACE.inventories += 1;
      return actual.fileRouteInventoryV1(...args);
    },
    printProject(...args: Parameters<typeof actual.printProject>) {
      const printed = actual.printProject(...args);
      const { append, drop } = PRINT_FAULT;
      if (drop !== null)
        return printed.map((file) => ({ ...file, text: file.text.replace(`${drop}\n`, "") }));
      if (append === null) return printed;
      return printed.map((file) =>
        file.text.includes(append.trim()) ? file : { ...file, text: `${file.text}${append}` },
      );
    },
  };
});
vi.mock("@karst/nf-transform/project", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@karst/nf-transform/project")>();
  return {
    ...actual,
    normalizeProjectModulesForColdDerivation(
      ...args: Parameters<typeof actual.normalizeProjectModulesForColdDerivation>
    ) {
      const [
        files,
        options,
        observeSourceUnitParse,
        observeAdditionalSourceParse = observeSourceUnitParse,
        fullProjectPaths,
      ] = args;
      if (
        fullProjectPaths !== undefined &&
        files.some((file) => file.path === BOUNDED_FAULT.path)
      ) {
        BOUNDED_FAULT.thrown += 1;
        throw new TypeError("injected bounded derivation invariant failure");
      }
      return actual.normalizeProjectModulesForColdDerivation(
        files,
        options,
        (path) => {
          PARSED_PATHS.push(path);
          observeSourceUnitParse(path);
        },
        (path) => {
          PARSED_PATHS.push(path);
          observeAdditionalSourceParse(path);
        },
        fullProjectPaths,
      );
    },
  };
});
const SOURCE_VIEW_TRACE = vi.hoisted(() => ({
  enabled: false,
  projected: false,
  filesReads: 0,
  backingRows: [] as string[],
  operations: [] as string[],
  projectedRows: [] as string[],
}));
vi.mock("@karst/atlas", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@karst/atlas")>();
  return {
    ...actual,
    observeProjectSourceViewV1<T>(
      observe: Parameters<typeof actual.observeProjectSourceViewV1>[0],
      operation: () => T,
    ): T {
      return actual.observeProjectSourceViewV1((event) => {
        if (SOURCE_VIEW_TRACE.enabled) {
          SOURCE_VIEW_TRACE.operations.push(event.kind);
          if (SOURCE_VIEW_TRACE.projected && event.kind === "source-view-row-read")
            SOURCE_VIEW_TRACE.projectedRows.push(event.path);
        }
        observe?.(event);
      }, operation);
    },
    async buildCanonicalProjectSource(
      ...[source, observe]: Parameters<typeof actual.buildCanonicalProjectSource>
    ) {
      return actual.buildCanonicalProjectSource(source, (event) => {
        if (SOURCE_VIEW_TRACE.enabled && event.kind.startsWith("source-view-")) {
          SOURCE_VIEW_TRACE.operations.push(event.kind);
          if (SOURCE_VIEW_TRACE.projected && event.kind === "source-view-row-read")
            SOURCE_VIEW_TRACE.projectedRows.push(event.path);
        }
        observe?.(event);
      });
    },
    async applyCanonicalProjectSourceDelta(
      ...[tree, delta, observe]: Parameters<typeof actual.applyCanonicalProjectSourceDelta>
    ) {
      const update = await actual.applyCanonicalProjectSourceDelta(tree, delta, (event) => {
        if (SOURCE_VIEW_TRACE.enabled && event.kind.startsWith("source-view-")) {
          SOURCE_VIEW_TRACE.operations.push(event.kind);
          if (SOURCE_VIEW_TRACE.projected && event.kind === "source-view-row-read")
            SOURCE_VIEW_TRACE.projectedRows.push(event.path);
        }
        observe?.(event);
      });
      if (!SOURCE_VIEW_TRACE.enabled) return update;
      SOURCE_VIEW_TRACE.projected = true;
      // This wraps the actual update source and backing view, without copying or
      // enumerating either. The authentic tree and changed-file evidence stay intact.
      const source = {
        revision: update.source.revision,
        get files() {
          SOURCE_VIEW_TRACE.filesReads += 1;
          const backing = update.source.files;
          return new Proxy(backing, {
            get(target, property, receiver) {
              const row = Reflect.get(target, property, receiver);
              if (
                typeof property === "string" &&
                /^(?:0|[1-9]\d*)$/u.test(property) &&
                row !== undefined
              ) {
                SOURCE_VIEW_TRACE.backingRows.push(row.path);
              }
              return row;
            },
          });
        },
      };
      return { ...update, source };
    },
  };
});
const NATIVE_SERIALIZATION_PHASE = vi.hoisted(() => ({ reconciled: false }));
const CONTENT_INDEX_TRACE = vi.hoisted(() => ({
  lookups: [] as string[],
  operations: [] as string[],
  changed: [] as string[],
  bytes: [] as string[],
  lookupOperations: [] as Array<{ readonly path: string; readonly operations: string[] }>,
}));
const RESOLUTION_TRACE = vi.hoisted(() => ({
  operations: [] as string[],
  inputOperations: [] as { kind: "source-parsed" | "public-summary-normalized"; path: string }[],
  constructedQueryKeys: [] as string[],
  abortController: null as AbortController | null,
  abortOperation: null as string | null,
  abortInput: null as { kind: "source-parsed" | "public-summary-normalized"; path: string } | null,
  throwInput: null as { kind: "source-parsed" | "public-summary-normalized"; path: string } | null,
}));
vi.mock("../src/project-resolution-index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/project-resolution-index.js")>();
  const traced =
    (observe: Parameters<typeof actual.bindResolutionIndexV1>[1]) =>
    (operation: Parameters<typeof observe>[0]) => {
      RESOLUTION_TRACE.operations.push(operation);
      observe(operation);
      if (operation === RESOLUTION_TRACE.abortOperation) RESOLUTION_TRACE.abortController?.abort();
    };
  return {
    ...actual,
    bindResolutionIndexV1(
      input: Parameters<typeof actual.bindResolutionIndexV1>[0],
      observe: Parameters<typeof actual.bindResolutionIndexV1>[1],
    ) {
      return actual.bindResolutionIndexV1(input, traced(observe));
    },
    constructResolutionQueryV1(
      input: Parameters<typeof actual.constructResolutionQueryV1>[0],
      observe: Parameters<typeof actual.constructResolutionQueryV1>[1],
    ) {
      RESOLUTION_TRACE.constructedQueryKeys.push(
        JSON.stringify([input.sourcePath, input.specifier, input.imported, input.local]),
      );
      const result = actual.constructResolutionQueryV1(input, traced(observe));
      return result;
    },
    updateResolutionIndexV1(
      input: Parameters<typeof actual.updateResolutionIndexV1>[0],
      mutations: Parameters<typeof actual.updateResolutionIndexV1>[1],
      observe: Parameters<typeof actual.updateResolutionIndexV1>[2],
    ) {
      return actual.updateResolutionIndexV1(input, mutations, traced(observe));
    },
    queriesForCandidate(
      input: Parameters<typeof actual.queriesForCandidate>[0],
      path: string,
      observe: Parameters<typeof actual.queriesForCandidate>[2],
    ) {
      return actual.queriesForCandidate(input, path, traced(observe));
    },
    queriesForSource(
      input: Parameters<typeof actual.queriesForSource>[0],
      path: string,
      observe: Parameters<typeof actual.queriesForSource>[2],
    ) {
      return actual.queriesForSource(input, path, traced(observe));
    },
    incomingResolutionEdges(
      input: Parameters<typeof actual.incomingResolutionEdges>[0],
      path: string,
      observe: Parameters<typeof actual.incomingResolutionEdges>[2],
    ) {
      return actual.incomingResolutionEdges(input, path, traced(observe));
    },
    outgoingResolutionEdges(
      input: Parameters<typeof actual.outgoingResolutionEdges>[0],
      path: string,
      observe: Parameters<typeof actual.outgoingResolutionEdges>[2],
    ) {
      return actual.outgoingResolutionEdges(input, path, traced(observe));
    },
    resolutionTargetIdentityV1(
      input: Parameters<typeof actual.resolutionTargetIdentityV1>[0],
      observe?: Parameters<typeof actual.resolutionTargetIdentityV1>[1],
    ) {
      return actual.resolutionTargetIdentityV1(input, traced(observe ?? (() => {})));
    },
  };
});
vi.mock("../src/project-content-index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/project-content-index.js")>();
  return {
    ...actual,
    lookupContentIndex(...[root, path, observe]: Parameters<typeof actual.lookupContentIndex>) {
      CONTENT_INDEX_TRACE.lookups.push(path);
      const lookupOperations: string[] = [];
      CONTENT_INDEX_TRACE.lookupOperations.push({ path, operations: lookupOperations });
      const entry = actual.lookupContentIndex(root, path, (operation) => {
        CONTENT_INDEX_TRACE.operations.push(operation);
        lookupOperations.push(operation);
        observe(operation);
      });
      return entry === undefined
        ? undefined
        : {
            ...entry,
            readBytes: () => {
              CONTENT_INDEX_TRACE.bytes.push(path);
              return entry.readBytes();
            },
          };
    },
    visitContentIndexChanges(
      ...[before, after, changed, observe]: Parameters<typeof actual.visitContentIndexChanges>
    ) {
      NATIVE_SERIALIZATION_PHASE.reconciled = true;
      return actual.visitContentIndexChanges(
        before,
        after,
        (path) => {
          CONTENT_INDEX_TRACE.changed.push(path);
          changed(path);
        },
        (operation) => {
          CONTENT_INDEX_TRACE.operations.push(operation);
          observe(operation);
        },
      );
    },
  };
});
import { hashCanonicalId } from "@karst/crypto";
import {
  fileRouteGeneratedModuleTargetIdV1,
  normalizeProjectModules,
  sourceContentHash,
  authenticatedAuthoredSourceTextOf,
  authenticatedSourceCommentsOf,
  issuedSpansOfV1,
  type NativeTargetV1,
} from "@karst/nf-transform";
import {
  acceptedProjectRevisionIdV2,
  sourceCompleteAcceptedTransitionV3,
  encodeCandidateKey,
  type AcceptedProjectTransitionEndpointV2,
  type AuthoredSiteRef,
  type AuthoredSiteRosterRow,
  type DeclarationCorrespondence,
  type SlotId,
} from "@karst/atlas";
import ts from "@typescript/typescript6";

import { deriveAuthoredSiteRoster } from "../src/authored-project-inventory.js";

import type {
  NativeReconciliationRequest,
  PreparationRequest,
} from "../src/project-authoring-input.js";
import {
  authoringReprintV1,
  canonicalNativePreparationRequestV1,
  coldAffectedClosureOracleV1,
  createColdProjectRevisionPreparer,
  decodedAnalysisCacheStatusV1,
  deriveColdProjectFacts,
  projectAnalysisCacheOfV1,
  projectFactAnalysisSnapshotV1,
  prepareProjectFactAnalysisSnapshotV1,
  emptyResolutionWork,
  isAuthenticSemanticProjectUnitFactsV1,
  retainedCurrentOwnerFactsV1,
  retainedInvalidationScheduleV1,
  retainedSemanticInventoryEvidenceV1,
  retainedFileRouteDiagnosticsV1,
  retainedFileRouteInventoryV1,
  retainedServerOnlyModulesV1,
  nativeFactsViewOfV1,
  observeResolutionInputOperationsV1,
  observeResolutionPreparationV1,
  prepareDirectAuthoredSiteCorrespondenceV2,
  resolutionOwnerInputsV1,
  scheduleInvalidationV1,
  type ColdAcceptedMaterial,
  type ColdRecoveryOptionsV1,
  type ColdFactDiagnostic,
  type ColdFactSnapshot,
  type ColdFactLoadAttempt,
  type ColdFactProvider,
  type ColdPreparedRevision,
} from "../src/project-revision-preparer.js";
import {
  currentOwnerCompilerFactsV1,
  currentProjectSelectsStyleV1,
} from "../src/project-revision-preparer-join.js";
import { retainedFileRoutePagesV1 } from "../src/file-route-inventory.js";
import { createProjectReleaseUpgradePreparer } from "../src/project-release-upgrade.js";
import {
  normalizedSourceFileForDerivedV1,
  normalizeProjectSourcesForDerive,
} from "../src/project-derive.js";
import { acceptedSourceAuthorImportableMembership } from "../src/accepted-source-membership.js";
import { deriveNativeRouterActionCensus } from "../src/native-router-action-census.js";
import { deriveColdSemanticProject } from "../src/project-derive.js";
import { nativeFactRowsV1 } from "./support/native-fact-rows.js";
import { resolvedBindingsV1 } from "./support/resolved-bindings.js";
import { projectNormalizationSnapshotV1 } from "../src/project-normalization-restore.js";
import {
  deriveAuthenticatedAuthoredSiteRoster,
  factAuthoredSiteRosterV1,
} from "../src/authored-site-occurrences.js";
import {
  canonicalSavedWorkspaceRevisionV2,
  savedProjectAssetV1,
  savedWorkspaceContentIdV2,
  type CompleteCanonicalProjectAssetsV1,
  resetSavedSourceCacheForTests,
} from "../src/project-preparation-foundation.js";
import {
  acceptedAdmissionProofV3,
  acceptedProjectRevisionV3,
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import type { AdmissionConfigurationV1, RoutingConfigurationV1 } from "@karst/nf-core";
import {
  buildSemanticInventoryV1,
  emptySemanticInventoryWork,
  updateSemanticInventoryOwnerV1,
} from "../src/project-semantic-inventory.js";
import type { ResolvedDerivationContextV1 } from "../src/project-revision-values.js";

const E = new TextEncoder();
const id = <P extends string>(prefix: P, value: number): `${P}${string}` =>
  hashCanonicalId(prefix, E.encode(`fixture:${value}`)) as `${P}${string}`;
const source = (...files: readonly [string, string][]) =>
  Object.freeze({
    revision: 1 as const,
    files: Object.freeze(
      files.map(([path, text]) =>
        Object.freeze({
          path,
          kind: path.endsWith(".css") ? ("stylesheet" as const) : ("module" as const),
          bytes: E.encode(text),
        }),
      ),
    ),
  });
const png = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  ),
);
const assets = (bytes = png) =>
  Object.freeze({
    revision: 1 as const,
    assets: Object.freeze([Object.freeze({ path: "public/pixel.png", bytes })]),
  });

const manyAssets = () => {
  const other = Uint8Array.from(png);
  const third = Uint8Array.from(png);
  other[other.length - 1] ^= 1;
  third[third.length - 2] ^= 1;
  return Object.freeze({
    revision: 1 as const,
    assets: Object.freeze([
      Object.freeze({ path: "public/other.png", bytes: other }),
      Object.freeze({ path: "public/pixel.png", bytes: png }),
      Object.freeze({ path: "public/third.png", bytes: third }),
    ]),
  });
};

/** The admission configuration `context()` binds; `withRouting` scopes a route directory. */
let CONTEXT_ADMISSION: AdmissionConfigurationV1 | undefined;
async function withRouting<T>(routing: RoutingConfigurationV1, run: () => Promise<T>): Promise<T> {
  CONTEXT_ADMISSION = {
    ...DEFAULT_ADMISSION_CONFIGURATION_V1,
    routing,
  };
  try {
    return await run();
  } finally {
    CONTEXT_ADMISSION = undefined;
  }
}

function context(seed = 1): ResolvedDerivationContextV1 {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(
    kind: K,
    offset: number,
  ) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [
        {
          revision: 1,
          name: `${kind}-fixture`,
          version: `v${seed + offset}`,
          bytes: E.encode(`${kind}:${seed + offset}`),
        },
      ],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: CONTEXT_ADMISSION ?? {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
    },
    parserCompiler: authority("parser-compiler", 1),
    catalogContracts: authority("catalog-contracts", 2),
    importResolution: authority("import-resolution", 4),
    correspondenceImpact: authority("correspondence-impact", 5),
    claimExtraction: authority("claim-extraction", 6),
    authorityInputDerivation: authority("authority-input-derivation", 7),
    preparationAlgorithm: authority("preparation-algorithm", 8),
  });
}

function contextWithImportResolution(seed: number): ResolvedDerivationContextV1 {
  const retained = context();
  return resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: retained.admissionConfiguration,
    parserCompiler: retained.parserCompiler,
    catalogContracts: retained.catalogContracts,
    importResolution: derivationAuthorityV1({
      revision: 1,
      kind: "import-resolution",
      components: [
        {
          revision: 1,
          name: "import-resolution-fixture",
          version: `v${seed}`,
          bytes: E.encode(`import-resolution:${seed}`),
        },
      ],
    }),
    correspondenceImpact: retained.correspondenceImpact,
    claimExtraction: retained.claimExtraction,
    authorityInputDerivation: retained.authorityInputDerivation,
    preparationAlgorithm: retained.preparationAlgorithm,
  });
}

async function material(
  text: string,
  seq: number,
  prior?: ColdAcceptedMaterial,
  extra = "",
  projectAssets: CompleteCanonicalProjectAssetsV1 = assets(),
): Promise<ColdAcceptedMaterial> {
  return materialFromSource(
    source(["app/main.ts", `export function value(): number { return ${text}; }${extra}`]),
    seq,
    prior,
    projectAssets,
  );
}

async function materialFromSource(
  projectSource: ColdAcceptedMaterial["source"],
  seq: number,
  prior?: ColdAcceptedMaterial,
  projectAssets: CompleteCanonicalProjectAssetsV1 = assets(),
  autoRepair = false,
  derivationContext: ResolvedDerivationContextV1 = context(),
): Promise<ColdAcceptedMaterial> {
  const result = await deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords: () => new Map() },
      source: projectSource,
      assets: projectAssets,
      derivationContext,
      autoRepair,
    },
    new AbortController().signal,
  );
  const head = Object.freeze({
    sessionId: "session",
    walEpoch: "wal",
    seq,
    projectId: result.facts.normalized.revision.normalizedProjectRevisionId,
  });
  const endpointInput = {
    head,
    sourceManifestId: result.facts.source.manifest.manifestId,
    projectAssetManifestId: result.facts.assets.manifest.manifestId,
    normalizedProjectRevisionId: result.facts.normalized.revision.normalizedProjectRevisionId,
  };
  const acceptedRevisionId = acceptedProjectRevisionIdV2(endpointInput);
  const nextRoster = deriveAuthoredSiteRoster(result.facts.derived, head);
  const correspondence =
    prior === undefined
      ? undefined
      : (
          await prepareDirectAuthoredSiteCorrespondenceV2({
            carriedModulePaths: [],
            previous: (
              await deriveColdProjectFacts(
                {
                  recordStore: { readCatalogRecords: () => new Map() },
                  source: prior.source,
                  assets: prior.assets,
                  derivationContext: context(),
                },
                new AbortController().signal,
              )
            ).facts.derived,
            next: result.facts.derived,
            previousHead: prior.accepted.head,
            nextHead: head,
            declarations: Object.freeze([]),
            declarationCandidates: Object.freeze([]),
            retainedEvidence: Object.freeze([]),
          })
        ).correspondence;
  const rosterId = nextRoster.rosterId;
  const accepted = acceptedProjectRevisionV3({
    revision: 3,
    admissionConfiguration: derivationContext.admissionConfiguration,
    acceptedRevisionId,
    head,
    sourceManifestId: endpointInput.sourceManifestId,
    projectAssetManifestId: endpointInput.projectAssetManifestId,
    derivedManifestId: result.facts.normalized.manifest.manifestId,
    normalizedProjectRevisionId: endpointInput.normalizedProjectRevisionId,
    derivationAuthority: {
      kind: "derivation-context",
      derivationContextId: derivationContext.id,
    },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: id("prep3_b3:", 100 + seq),
      assessment: {
        kind: "admission-assessment",
        admissionAssessmentId: id("aa2_b3:", 100 + seq),
      },
    }),
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
    authoredSites: {
      rosterId,
      lineageWitnessIds: [],
      ...(correspondence === undefined
        ? {}
        : { correspondenceId: correspondence.correspondenceId }),
    },
  });
  return Object.freeze({
    accepted,
    source: result.facts.source.source,
    assets: result.facts.assets.complete,
    normalized: result.facts.normalized,
    ...(correspondence === undefined ? {} : { correspondence }),
  });
}

async function nativeObservation(
  basis: NativeReconciliationRequest,
  source: ColdAcceptedMaterial["source"],
  assets: CompleteCanonicalProjectAssetsV1,
  generation = 2,
): Promise<NativeReconciliationRequest> {
  const sources = await Promise.all(
    source.files.map(async (file) => ({
      canonicalPath: file.path,
      contentHash: await sourceContentHash(file.bytes),
      bytes: file.bytes,
      scriptSnapshot: ts.ScriptSnapshot.fromString(new TextDecoder().decode(file.bytes)),
    })),
  );
  const savedAssets = assets.assets.map((asset) => savedProjectAssetV1(asset.path, asset.bytes));
  const workspace = {
    ...basis.workspaceRevision.ref,
    generation,
    contentId: savedWorkspaceContentIdV2(
      sources.map(({ canonicalPath, contentHash }) => ({ canonicalPath, contentHash })),
      savedAssets.map(({ path, contentId, byteLength, mimeType }) => ({
        path,
        contentId,
        byteLength,
        mimeType,
      })),
    ),
  };
  return {
    ...basis,
    workspaceRevision: { ...basis.workspaceRevision, ref: workspace, sources, assets: savedAssets },
    candidateKey: { ...basis.candidateKey, workspace },
    sourceObservation: {
      kind: "newer-saved-revision",
      workspace,
      acknowledgementRevision: basis.contentAcknowledgement.workspace,
      proof: { adapter: "test", cursor: String(generation) },
    },
  } as unknown as NativeReconciliationRequest;
}

function resetSourceViewTrace(): void {
  SOURCE_VIEW_TRACE.projected = false;
  SOURCE_VIEW_TRACE.filesReads = 0;
  SOURCE_VIEW_TRACE.backingRows.length = 0;
  SOURCE_VIEW_TRACE.operations.length = 0;
  SOURCE_VIEW_TRACE.projectedRows.length = 0;
}
function expectActualSourceViewWork(
  attempt: Awaited<ReturnType<ReturnType<typeof createColdProjectRevisionPreparer>["prepare"]>>,
): void {
  for (const [event, field] of [
    ["source-view-read", "sourceViewReads"],
    ["source-view-row-read", "sourceViewRowsRead"],
    ["source-view-index-read", "sourceViewIndexReads"],
    ["source-view-path-compare", "sourceViewPathComparisons"],
    ["source-view-sort-compare", "sourceViewSortComparisons"],
  ] as const) {
    expect(
      attempt.work.contentProjection[field] + attempt.work.acknowledgedBasisAudit[field],
      event,
    ).toBe(SOURCE_VIEW_TRACE.operations.filter((kind) => kind === event).length);
  }
}

function resetContentIndexTrace() {
  NATIVE_SERIALIZATION_PHASE.reconciled = false;
  for (const events of Object.values(CONTENT_INDEX_TRACE)) events.length = 0;
  PARSED_PATHS.length = 0;
  RESOLUTION_TRACE.operations.length = 0;
  RESOLUTION_TRACE.inputOperations.length = 0;
  RESOLUTION_TRACE.constructedQueryKeys.length = 0;
  RESOLUTION_TRACE.abortController = null;
  RESOLUTION_TRACE.abortOperation = null;
  RESOLUTION_TRACE.abortInput = null;
  RESOLUTION_TRACE.throwInput = null;
}

function withResolutionInputTrace<T>(operation: () => Promise<T>): Promise<T> {
  return observeResolutionInputOperationsV1((inputOperation) => {
    RESOLUTION_TRACE.inputOperations.push(inputOperation);
    if (
      RESOLUTION_TRACE.abortInput?.kind === inputOperation.kind &&
      RESOLUTION_TRACE.abortInput.path === inputOperation.path
    )
      RESOLUTION_TRACE.abortController?.abort();
    if (
      RESOLUTION_TRACE.throwInput?.kind === inputOperation.kind &&
      RESOLUTION_TRACE.throwInput.path === inputOperation.path
    )
      throw new Error(`${inputOperation.kind} failed for ${inputOperation.path}`);
  }, operation);
}

function expectActualResolutionWork(
  attempt: Awaited<ReturnType<ReturnType<typeof createColdProjectRevisionPreparer>["prepare"]>>,
  direct: Partial<Record<keyof ReturnType<typeof emptyResolutionWork>, number>> = {},
): void {
  const observed = Object.fromEntries(
    Object.keys(attempt.work.resolution).map((operation) => {
      const count =
        operation === "resolutionParseUnits"
          ? RESOLUTION_TRACE.inputOperations.filter((item) => item.kind === "source-parsed").length
          : operation === "resolutionNormalizeUnits"
            ? RESOLUTION_TRACE.inputOperations.filter(
                (item) => item.kind === "public-summary-normalized",
              ).length
            : operation === "resolutionFallbacks"
              ? 0
              : RESOLUTION_TRACE.operations.filter((item) => item === operation).length;
      return [operation, count + (direct[operation as keyof typeof direct] ?? 0)];
    }),
  );
  expect(attempt.work.resolution).toEqual(observed);
}

function expectIndependentResolutionWork(
  attempt: Awaited<ReturnType<ReturnType<typeof createColdProjectRevisionPreparer>["prepare"]>>,
  operations: readonly string[],
): void {
  expect(attempt.work.resolution).toEqual(
    Object.fromEntries(
      Object.keys(emptyResolutionWork()).map((operation) => [
        operation,
        operations.filter((observed) => observed === operation).length,
      ]),
    ),
  );
}

function namedResolutions<T extends { readonly imported: string | null }>(
  rows: readonly T[],
): readonly T[] {
  return rows.filter((row) => row.imported !== null && row.imported !== "current");
}

function expectActualNativeIndexWork(
  attempt: Awaited<ReturnType<ReturnType<typeof createColdProjectRevisionPreparer>["prepare"]>>,
  canonicalizationLookups = 0,
) {
  const canonicalizationOperations =
    canonicalizationLookups === 0
      ? []
      : CONTENT_INDEX_TRACE.lookupOperations
          .slice(-canonicalizationLookups)
          .flatMap((lookup) => lookup.operations);
  for (const [key, count] of Object.entries(attempt.work.nativeReconciliation)) {
    if (key.startsWith("contentIndex")) {
      expect(count, key).toBe(
        CONTENT_INDEX_TRACE.operations.filter((operation) => operation === key).length -
          canonicalizationOperations.filter((operation) => operation === key).length,
      );
    }
  }
}

function expectSemanticInventoryOracle(
  warm: {
    readonly prepared: {
      readonly facts: Parameters<typeof retainedSemanticInventoryEvidenceV1>[0];
    };
  },
  cold: Awaited<ReturnType<typeof deriveColdProjectFacts>>,
): void {
  const warmEvidence = retainedSemanticInventoryEvidenceV1(warm.prepared.facts);
  const coldEvidence = retainedSemanticInventoryEvidenceV1(cold.facts);
  expect(warmEvidence).toBeDefined();
  expect(coldEvidence).toBeDefined();
  for (const family of [
    "correspondenceDeclarations",
    "uniqueness",
    "references",
    "impact",
    "queries",
    "routerActions",
  ] as const) {
    expect(warmEvidence?.[family].rootId, family).toBe(coldEvidence?.[family].rootId);
    expect(warmEvidence?.[family].ownerCount, family).toBe(coldEvidence?.[family].ownerCount);
    expect(warmEvidence?.[family].rowCount, family).toBe(coldEvidence?.[family].rowCount);
  }
}

type InventoryEvidenceNode = Readonly<
  | { kind: "leaf"; owner: string; provenanceId: string; rows: readonly unknown[] }
  | { kind: "branch"; children: readonly (InventoryEvidenceNode | undefined)[] }
>;

function inventoryOwnerEvidence(
  root: InventoryEvidenceNode | undefined,
  owner: string,
): Extract<InventoryEvidenceNode, { kind: "leaf" }> | undefined {
  if (root === undefined) return undefined;
  if (root.kind === "leaf") return root.owner === owner ? root : undefined;
  for (const child of root.children) {
    const found = inventoryOwnerEvidence(child, owner);
    if (found !== undefined) return found;
  }
  return undefined;
}

function materialWithContext(
  value: ColdAcceptedMaterial,
  derivationContext: ResolvedDerivationContextV1,
): ColdAcceptedMaterial {
  const { acceptedRecordId: _acceptedRecordId, ...payload } = value.accepted;
  return Object.freeze({
    ...value,
    accepted: acceptedProjectRevisionV3({
      ...payload,
      derivationAuthority: {
        kind: "derivation-context",
        derivationContextId: derivationContext.id,
      },
    }),
  });
}

/** A draft read whose outcome is expected reports no fault. */
function failOnDraftFault(rows: readonly ColdFactDiagnostic[]): void {
  throw new Error(`unexpected draft read fault: ${rows[0]!.message}`);
}

function provider(
  current: ColdAcceptedMaterial | null,
  loads: readonly ColdAcceptedMaterial[] = current === null ? [] : [current],
): ColdFactProvider & { readonly calls: string[]; readonly authorityCalls: string[] } {
  const calls: string[] = [];
  const authorityCalls: string[] = [];
  return {
    readCatalogRecords: () => new Map(),
    calls,
    authorityCalls,
    accepted: () => current?.accepted ?? null,
    async loadAccepted(selector): Promise<ColdFactLoadAttempt> {
      const head =
        selector.kind === "accepted-revision" ? selector.accepted.head : selector.endpoint.head;
      calls.push(`${head.seq}:${head.projectId}`);
      const found = loads.find(
        (row) =>
          row.accepted.head.seq === head.seq && row.accepted.head.projectId === head.projectId,
      );
      return found === undefined ? { kind: "missing" } : { kind: "loaded", material: found };
    },
    async loadAcceptedTransitionAuthority(selected) {
      authorityCalls.push(`${selected.head.seq}:${selected.head.projectId}`);
      const found = loads.find(
        (row) =>
          row.accepted.head.seq === selected.head.seq &&
          row.accepted.head.projectId === selected.head.projectId,
      );
      if (found === undefined) return { kind: "missing" };
      if (found.correspondence === undefined)
        return {
          kind: "loaded",
          authority: {
            accepted: found.accepted,
            transition: sourceCompleteAcceptedTransitionV3({
              revision: 3,
              kind: "opening",
              from: null,
              to: endpoint(found),
            }),
          },
        };
      const predecessor = loads.find(
        (row) =>
          row.accepted.head.sessionId === found.correspondence!.fromHead.sessionId &&
          row.accepted.head.walEpoch === found.correspondence!.fromHead.walEpoch &&
          row.accepted.head.seq === found.correspondence!.fromHead.seq &&
          row.accepted.head.projectId === found.correspondence!.fromHead.projectId,
      );
      if (predecessor === undefined) return { kind: "missing" };
      return {
        kind: "loaded",
        authority: {
          accepted: found.accepted,
          transition: sourceCompleteAcceptedTransitionV3({
            revision: 3,
            kind: "successor",
            from: endpoint(predecessor),
            to: endpoint(found),
            correspondenceId: found.correspondence.correspondenceId,
          }),
        },
      };
    },
  };
}

function advancingProvider(initial: ColdAcceptedMaterial): ColdFactProvider & {
  advance(value: ColdAcceptedMaterial): void;
} {
  let current = initial;
  const materials = [initial];
  return {
    readCatalogRecords: () => new Map(),
    accepted: () => current.accepted,
    async loadAccepted(selector): Promise<ColdFactLoadAttempt> {
      const head =
        selector.kind === "accepted-revision" ? selector.accepted.head : selector.endpoint.head;
      const material = materials.find(
        (candidate) =>
          candidate.accepted.head.sessionId === head.sessionId &&
          candidate.accepted.head.walEpoch === head.walEpoch &&
          candidate.accepted.head.seq === head.seq &&
          candidate.accepted.head.projectId === head.projectId,
      );
      return material === undefined ? { kind: "missing" } : { kind: "loaded", material };
    },
    async loadAcceptedTransitionAuthority(selected) {
      const found = materials.find(
        (row) =>
          row.accepted.head.sessionId === selected.head.sessionId &&
          row.accepted.head.walEpoch === selected.head.walEpoch &&
          row.accepted.head.seq === selected.head.seq &&
          row.accepted.head.projectId === selected.head.projectId,
      );
      if (found === undefined) return { kind: "missing" };
      if (found.correspondence === undefined)
        return {
          kind: "loaded",
          authority: {
            accepted: found.accepted,
            transition: sourceCompleteAcceptedTransitionV3({
              revision: 3,
              kind: "opening",
              from: null,
              to: endpoint(found),
            }),
          },
        };
      const predecessor = materials.find(
        (row) =>
          row.accepted.head.sessionId === found.correspondence!.fromHead.sessionId &&
          row.accepted.head.walEpoch === found.correspondence!.fromHead.walEpoch &&
          row.accepted.head.seq === found.correspondence!.fromHead.seq &&
          row.accepted.head.projectId === found.correspondence!.fromHead.projectId,
      );
      if (predecessor === undefined) return { kind: "missing" };
      return {
        kind: "loaded",
        authority: {
          accepted: found.accepted,
          transition: sourceCompleteAcceptedTransitionV3({
            revision: 3,
            kind: "successor",
            from: endpoint(predecessor),
            to: endpoint(found),
            correspondenceId: found.correspondence.correspondenceId,
          }),
        },
      };
    },
    advance(value): void {
      current = value;
      materials.push(value);
    },
  };
}

type PreparedAttempt = Extract<
  Awaited<ReturnType<ReturnType<typeof createColdProjectRevisionPreparer>["prepare"]>>,
  { readonly kind: "prepared" }
>;

function acceptPreparedSuccessor(attempt: PreparedAttempt): ColdAcceptedMaterial {
  if (attempt.prepared.correspondence.kind !== "successor") {
    throw new TypeError("expected a prepared successor");
  }
  const facts = attempt.prepared.facts;
  const correspondence = attempt.prepared.correspondence.value;
  const head = correspondence.toHead;
  const endpointInput = {
    head,
    sourceManifestId: facts.source.manifest.manifestId,
    projectAssetManifestId: facts.assets.manifest.manifestId,
    normalizedProjectRevisionId: facts.normalized.revision.normalizedProjectRevisionId,
  };
  const acceptedRevisionId = acceptedProjectRevisionIdV2(endpointInput);
  return Object.freeze({
    accepted: acceptedProjectRevisionV3({
      revision: 3,
      admissionConfiguration: attempt.prepared.admissionConfiguration,
      acceptedRevisionId,
      head,
      sourceManifestId: endpointInput.sourceManifestId,
      projectAssetManifestId: endpointInput.projectAssetManifestId,
      derivedManifestId: facts.normalized.manifest.manifestId,
      normalizedProjectRevisionId: endpointInput.normalizedProjectRevisionId,
      derivationAuthority: {
        kind: "derivation-context",
        derivationContextId: attempt.prepared.derivationContextId,
      },
      admission: acceptedAdmissionProofV3({
        revision: 3,
        preparedRevisionId: id("prep3_b3:", 500 + head.seq),
        assessment: {
          kind: "admission-assessment",
          admissionAssessmentId: id("aa2_b3:", 500 + head.seq),
        },
      }),
      clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
      serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
      authoredSites: {
        rosterId: correspondence.nextRosterId,
        correspondenceId: correspondence.correspondenceId,
        lineageWitnessIds: [],
      },
    }),
    source: facts.source.source,
    assets: facts.assets.complete,
    normalized: facts.normalized,
    correspondence,
  });
}

function recoveryBasis(value: ColdAcceptedMaterial) {
  return {
    kind: "accepted-revision" as const,
    acceptedRevision: value.accepted,
    derivationContext: context(),
  };
}

async function replaceSourceRequest(
  accepted: ColdAcceptedMaterial,
  next: string,
): Promise<PreparationRequest> {
  return replaceSourcePathRequest(accepted, accepted.source.files[0]!.path, next);
}

async function replaceSourcePathRequest(
  accepted: ColdAcceptedMaterial,
  path: string,
  next: string,
): Promise<PreparationRequest> {
  return replaceSourcePathsRequest(accepted, [[path, next]]);
}

async function replaceSourcePathsRequest(
  accepted: ColdAcceptedMaterial,
  replacements: ReadonlyArray<readonly [path: string, next: string]>,
): Promise<PreparationRequest> {
  return {
    kind: "project-source",
    change: {
      kind: "source-change",
      version: 1,
      basis: {
        revision: 3,
        accepted: {
          acceptedRevisionId: accepted.accepted.acceptedRevisionId,
          acceptedRecordId: accepted.accepted.acceptedRecordId,
        },
        head: accepted.accepted.head,
        derivationContextId: context().id,
      },
      changes: await Promise.all(
        replacements.map(async ([path, next]) => {
          const prior = accepted.source.files.find((file) => file.path === path);
          if (prior === undefined) throw new TypeError(`missing source fixture ${path}`);
          return {
            operation: "replace-source-unit" as const,
            path: prior.path,
            expectedContentHash: await sourceContentHash(prior.bytes),
            source: E.encode(next),
          };
        }),
      ),
    },
    derivationContext: context(),
  } as unknown as PreparationRequest;
}

async function laneRequest(
  lane: "protocol" | "native",
  accepted: ColdAcceptedMaterial,
  nativeBasis: NativeReconciliationRequest,
  template: PreparationRequest,
  input: {
    readonly nativeSource: ColdAcceptedMaterial["source"];
    readonly sourceChanges: readonly Record<string, unknown>[];
  },
): Promise<PreparationRequest | NativeReconciliationRequest> {
  if (lane === "native") return nativeObservation(nativeBasis, input.nativeSource, accepted.assets);
  if (template.kind !== "project-source") throw new TypeError("expected project-source template");
  return {
    ...template,
    change: { ...template.change, changes: input.sourceChanges },
  } as unknown as PreparationRequest;
}

function endpoint(value: ColdAcceptedMaterial): AcceptedProjectTransitionEndpointV2 {
  return Object.freeze({
    head: value.accepted.head,
    sourceManifestId: value.accepted.sourceManifestId,
    projectAssetManifestId: value.accepted.projectAssetManifestId,
    normalizedProjectRevisionId: value.accepted.normalizedProjectRevisionId,
    acceptedRevisionId: value.accepted.acceptedRevisionId,
  });
}

async function nativeRecoveryRequest(
  h1: ColdAcceptedMaterial,
  h2: ColdAcceptedMaterial,
  transitions: readonly ReturnType<typeof sourceCompleteAcceptedTransitionV3>[],
): Promise<NativeReconciliationRequest> {
  const savedAssets = h1.assets.assets.map((asset) => savedProjectAssetV1(asset.path, asset.bytes));
  const savedSources = await Promise.all(
    h1.source.files.map(async (file) => ({
      canonicalPath: file.path,
      contentHash: await sourceContentHash(file.bytes),
      bytes: file.bytes,
      scriptSnapshot: ts.ScriptSnapshot.fromString(new TextDecoder().decode(file.bytes)),
    })),
  );
  const ref = {
    attachmentId: "a",
    bindingIncarnation: 1,
    generation: 1,
    contentId: savedWorkspaceContentIdV2(
      savedSources.map(({ canonicalPath, contentHash }) => ({ canonicalPath, contentHash })),
      savedAssets.map(({ path, contentId, byteLength, mimeType }) => ({
        path,
        contentId,
        byteLength,
        mimeType,
      })),
    ),
  };
  return {
    kind: "native-reconciliation",
    workspaceRevision: {
      revision: 2,
      ref,
      watchCursors: [],
      sources: savedSources,
      assets: savedAssets,
    },
    acceptedRevision: h2.accepted,
    candidateKey: {
      head: h2.accepted.head as never,
      workspace: ref,
      derivationFingerprint: "cold",
    },
    contentAcknowledgement: {
      revision: 2,
      attachmentId: ref.attachmentId,
      workspace: ref,
      head: h1.accepted.head,
      sources: savedSources.map(({ canonicalPath, contentHash }) => ({
        canonicalPath,
        contentHash,
        blobRef: `source:${canonicalPath}`,
      })),
      assets: savedAssets.map(({ path, contentId, byteLength, mimeType }) => ({
        path,
        contentId,
        byteLength,
        mimeType,
        blobRef: `asset:${path}`,
      })),
      observationProof: { adapter: "test", cursor: "1" },
    },
    acknowledgedSources: savedSources.map(({ canonicalPath, contentHash, bytes }) => ({
      canonicalPath,
      contentHash,
      bytes,
    })),
    acknowledgedAssets: savedAssets,
    acceptedAuthority: {
      revision: 3,
      cursor: {
        revision: 2,
        attachmentId: ref.attachmentId,
        floor: endpoint(h1),
        tail: endpoint(h2),
        generation: ref.generation,
      },
      transitions: transitions as never,
    },
    sourceObservation: {
      kind: "unchanged-since-acknowledgement",
      workspace: ref,
      acknowledgementRevision: ref,
      proof: { adapter: "test", cursor: "2" },
    },
    derivationContext: context(),
  } as unknown as NativeReconciliationRequest;
}

/** The module that declares, or holds, a native target; null for a package or unresolved target. */
function nativeTargetModuleV1(target: NativeTargetV1): string | null {
  if (target.kind === "decl") return target.key.modulePath;
  return target.kind === "site" || target.kind === "binding" ? target.path : null;
}

/** The edges of the calls of `path`: kind and the module the callee is declared in. */
function callEdgesAt(facts: ColdFactSnapshot, path: string) {
  return nativeFactsViewOfV1(facts)
    .calls(path)
    .flatMap((call) =>
      call.edge === null
        ? []
        : [{ kind: call.edge.kind, targetPath: nativeTargetModuleV1(call.edge.target) }],
    );
}

/** The modules the render edges of `path` name. */
function renderTargetsAt(facts: ColdFactSnapshot, path: string): readonly (string | null)[] {
  return nativeFactsViewOfV1(facts)
    .renderEdges(path)
    .map((edge) => nativeTargetModuleV1(edge.target));
}

// Capture work counts include saved-source reuse; each test starts cold.
beforeEach(() => resetSavedSourceCacheForTests());

describe("file-route inventory preparation", () => {
  const ROUTING: RoutingConfigurationV1 = { directory: "app/routes", pages: "explicit" };
  const helper = (value: number) => `export const limit = ${value};`;
  const get = 'export function GET(): string { return "ok"; }';
  // Helpers under the route directory are not routes; the accepted revision has no route roles.
  const files = (replacements: Readonly<Record<string, string>> = {}): [string, string][] =>
    Object.entries({
      "app/main.ts": "export function value(): number { return 1; }",
      "app/routes/(a)/api/users.ts": helper(1),
      "app/routes/(b)/api/users.ts": helper(2),
      "app/routes/api/users.ts": helper(3),
      "app/routes/util0.ts": helper(4),
      "app/routes/util1.ts": helper(5),
      ...replacements,
    })
      .filter(([, text]) => text.length > 0)
      .sort(([left], [right]) => (left < right ? -1 : 1));
  const fileRoutes = (facts: ColdFactSnapshot) => {
    const retained = retainedFileRouteInventoryV1(facts);
    return retained === null
      ? null
      : {
          entries: retained.inventory.entries.map((entry) => [
            entry.relPath,
            entry.routePath,
            entry.roles.methods.join(","),
          ]),
          structureVersion: retained.inventory.structureVersion,
          diagnostics: retained.inventory.diagnostics.map((row) => ({
            code: row.code,
            repair: row.repair,
          })),
        };
  };
  async function recovered(
    lane: "native" | "protocol",
    base: Readonly<Record<string, string>> = {},
  ) {
    const accepted = await materialFromSource(source(...files(base)), 0);
    const nativeBasis = await nativeRecoveryRequest(accepted, accepted, []);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    const recovery = await preparer.recover(
      lane === "native"
        ? { kind: "native-reconciliation", request: nativeBasis }
        : recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    if (recovery.kind !== "recovered") throw new Error(`recovery ${recovery.kind}`);
    const predecessor = recovery.recovered[0]!.facts;
    const change = async (replacements: Readonly<Record<string, string>>) =>
      preparer.prepare(
        lane === "native"
          ? await nativeObservation(
              nativeBasis,
              source(...files({ ...base, ...replacements })),
              accepted.assets,
            )
          : await replaceSourcePathsRequest(accepted, Object.entries(replacements)),
        new AbortController().signal,
      );
    return { accepted, preparer, predecessor, change };
  }
  const coldOracle = async (replacements: Readonly<Record<string, string>>) =>
    (
      await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: source(...files(replacements)),
          assets: assets(),
          derivationContext: context(),
        },
        new AbortController().signal,
      )
    ).facts;

  it.each(["native", "protocol"] as const)(
    "%s changes produce the cold inventory and refusals",
    (lane) =>
      withRouting(ROUTING, async () => {
        const h = await recovered(lane);
        expect(fileRoutes(h.predecessor)).toMatchObject({ entries: [], diagnostics: [] });
        const accepted = retainedFileRouteInventoryV1(h.predecessor);

        // An export-shape change adds an HTTP entry.
        const shaped = await h.change({ "app/routes/api/users.ts": get });
        if (shaped.kind !== "prepared") throw new Error(`shape change ${shaped.kind}`);
        const oracle = fileRoutes(await coldOracle({ "app/routes/api/users.ts": get }));
        expect(fileRoutes(shaped.prepared.facts)).toEqual(oracle);
        expect(oracle).toMatchObject({
          entries: [["api/users", "/api/users", "GET"]],
          diagnostics: [],
        });
        expect(retainedFileRouteInventoryV1(shaped.prepared.facts)!.work).toEqual({
          moduleFacts: 1,
          inventoryBuilds: 1,
        });
        h.preparer.releasePrepared(shaped.prepared);

        // Two group-qualified files claiming one HTTP path refuse the candidate; the predecessor is untouched.
        const ambiguous = await h.change({
          "app/routes/(a)/api/users.ts": get,
          "app/routes/(b)/api/users.ts": get,
        });
        if (ambiguous.kind !== "prepared") throw new Error(`ambiguous change ${ambiguous.kind}`);
        expect(retainedFileRouteDiagnosticsV1(ambiguous.prepared.facts)).toMatchObject([
          {
            code: "KST_ROUTE_PATH_CONFLICT",
            repair: {
              id: "route-pattern-conflict",
              params: {
                kind: "http",
                pattern: "/api/users",
                files: ["app/routes/(a)/api/users.ts", "app/routes/(b)/api/users.ts"],
              },
            },
          },
        ]);
        expect(fileRoutes(ambiguous.prepared.facts)).toEqual(
          fileRoutes(
            await coldOracle({
              "app/routes/(a)/api/users.ts": get,
              "app/routes/(b)/api/users.ts": get,
            }),
          ),
        );
        h.preparer.releasePrepared(ambiguous.prepared);
        expect(retainedFileRouteInventoryV1(h.predecessor)).toBe(accepted);

        // A body edit re-derives only the edited module and reuses the inventory unchanged.
        FILE_ROUTE_TRACE.moduleFacts = 0;
        FILE_ROUTE_TRACE.inventories = 0;
        const body = await h.change({ "app/routes/util0.ts": helper(40) });
        if (body.kind !== "prepared") throw new Error(`body change ${body.kind}`);
        expect(FILE_ROUTE_TRACE).toEqual({ moduleFacts: 1, inventories: 0 });
        expect(retainedFileRouteInventoryV1(body.prepared.facts)!.inventory).toBe(
          accepted!.inventory,
        );
        expect(retainedFileRouteInventoryV1(body.prepared.facts)!.work).toEqual({
          moduleFacts: 1,
          inventoryBuilds: 0,
        });
        h.preparer.releasePrepared(body.prepared);

        // A route file that re-exports with `export *` is refused by normalization.
        const star = await h.change({ "app/routes/api/users.ts": 'export * from "../util0";' });
        expect(star.kind).toBe("refused");
      }),
  );

  it("warm changes keep the `server-only` modules a cold derivation marks; others reuse the set", async () => {
    const h = await recovered("protocol");
    const unmarked = retainedServerOnlyModulesV1(h.predecessor);
    expect(unmarked).toEqual([]);
    const marker = { "app/routes/util0.ts": `import "server-only";\n${helper(4)}` };
    const marked = await h.change(marker);
    if (marked.kind !== "prepared") throw new Error(`marker change ${marked.kind}`);
    expect(retainedServerOnlyModulesV1(marked.prepared.facts)).toEqual(
      retainedServerOnlyModulesV1(await coldOracle(marker)),
    );
    expect(retainedServerOnlyModulesV1(marked.prepared.facts)).toEqual(["app/routes/util0.ts"]);
    h.preparer.releasePrepared(marked.prepared);
    const body = await h.change({ "app/routes/util1.ts": helper(50) });
    if (body.kind !== "prepared") throw new Error(`body change ${body.kind}`);
    expect(retainedServerOnlyModulesV1(body.prepared.facts)).toBe(unmarked);
    h.preparer.releasePrepared(body.prepared);
  });

  it("removing the `server-only` marker or deleting a marked module leaves it out of the set, as a cold derivation does", async () => {
    const base = { "app/routes/util0.ts": `import "server-only";\n${helper(4)}` };
    const h = await recovered("native", base);
    expect(retainedServerOnlyModulesV1(h.predecessor)).toEqual(["app/routes/util0.ts"]);
    for (const [label, replacement] of [
      ["unmarked", { "app/routes/util0.ts": helper(4) }],
      ["deleted", { "app/routes/util0.ts": "" }],
    ] as const) {
      const attempt = await h.change(replacement);
      if (attempt.kind !== "prepared") throw new Error(`${label} change ${attempt.kind}`);
      const oracle = await coldOracle({ ...base, ...replacement });
      expect(retainedServerOnlyModulesV1(attempt.prepared.facts), label).toEqual(
        retainedServerOnlyModulesV1(oracle),
      );
      expect(retainedServerOnlyModulesV1(attempt.prepared.facts), label).toEqual([]);
      expect(
        attempt.prepared.facts.derived.files.some((file) => file.path === "app/routes/util0.ts"),
        label,
      ).toBe(label === "unmarked");
      h.preparer.releasePrepared(attempt.prepared);
    }
  });

  it("native add, remove and rename update the inventory like a cold derivation", () =>
    withRouting(ROUTING, async () => {
      const h = await recovered("native");
      const renamed = {
        "app/routes/util1.ts": "",
        "app/routes/api/items/[id].ts": get,
        "app/routes/api/users.ts": "",
      };
      const attempt = await h.change(renamed);
      if (attempt.kind !== "prepared") throw new Error(`rename ${attempt.kind}`);
      expect(fileRoutes(attempt.prepared.facts)).toEqual(fileRoutes(await coldOracle(renamed)));
      expect(fileRoutes(attempt.prepared.facts)!.entries).toEqual([
        ["api/items/[id]", "/api/items/:id", "GET"],
      ]);
      h.preparer.releasePrepared(attempt.prepared);
    }));

  it("analysis restore derives the inventory from restored NF", () =>
    withRouting(ROUTING, async () => {
      const facts = await coldOracle({ "app/routes/api/users.ts": get });
      await prepareProjectFactAnalysisSnapshotV1(facts);
      const snapshot = projectNormalizationSnapshotV1(
        facts.derived,
        projectFactAnalysisSnapshotV1(facts),
      );
      if (snapshot === undefined) throw new Error("No authentic normalization snapshot");
      const restored = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: facts.source.source,
          assets: assets(),
          derivationContext: context(),
          restoredNormalization: { normalized: facts.normalized, snapshot },
        },
        new AbortController().signal,
      );
      expect(fileRoutes(restored.facts)).toEqual(fileRoutes(facts));
    }));

  it.each(["native", "protocol"] as const)(
    "%s createRouter path edits re-run the GET/page check on an unchanged inventory",
    (lane) =>
      withRouting(ROUTING, async () => {
        const pages = (path: string) =>
          [
            'import { createRouter } from "@solidjs/router";',
            "function Users() { return <main>users</main>; }",
            `const Router = createRouter({ routes: [{ path: "/api", children: [{ path: "${path}", component: Users }] }] });`,
            "export default function App() { return <Router>{(props) => props.children}</Router>; }",
            "",
          ].join("\n");
        const handlers = `${get}\nexport function POST(): string { return "made"; }`;
        const base = { "app/pages.tsx": pages("/members"), "app/routes/api/users.ts": handlers };
        const h = await recovered(lane, base);
        const accepted = retainedFileRouteInventoryV1(h.predecessor)!;
        expect(accepted.diagnostics).toEqual([]);
        FILE_ROUTE_TRACE.inventories = 0;
        const moved = await h.change({ "app/pages.tsx": pages("/users") });
        if (moved.kind !== "prepared") throw new Error(`page move ${moved.kind}`);
        const retained = retainedFileRouteInventoryV1(moved.prepared.facts)!;
        // The route facts are unchanged, so the inventory is reused; the conflict check still ran.
        expect(FILE_ROUTE_TRACE.inventories).toBe(0);
        expect(retained.inventory).toBe(accepted.inventory);
        expect(
          retainedFileRouteDiagnosticsV1(moved.prepared.facts).map((row) => ({
            code: row.code,
            params: row.repair.params,
          })),
        ).toEqual([
          {
            code: "KST_ROUTE_PATH_CONFLICT",
            params: {
              kind: "http-page",
              pattern: "/api/users",
              files: ["app/pages.tsx", "app/routes/api/users.ts"],
              methods: ["GET"],
            },
          },
        ]);
        expect(retainedFileRouteDiagnosticsV1(moved.prepared.facts)).toEqual(
          retainedFileRouteDiagnosticsV1(
            await coldOracle({ ...base, "app/pages.tsx": pages("/users") }),
          ),
        );
        h.preparer.releasePrepared(moved.prepared);
      }),
  );

  it("a GET or HEAD handler at a public asset path refuses; other methods and patterns are legal", () =>
    withRouting(ROUTING, async () => {
      // `assets()` saves `public/pixel.png`, which the gateway serves at `/pixel.png` first.
      const refusals = async (replacements: Readonly<Record<string, string>>) =>
        retainedFileRouteDiagnosticsV1(await coldOracle(replacements)).map((row) => ({
          code: row.code,
          params: row.repair.params,
        }));
      expect(await refusals({ "app/routes/PIXEL.png.ts": get })).toEqual([
        {
          code: "KST_ROUTE_PATH_CONFLICT",
          params: {
            kind: "http-asset",
            pattern: "/pixel.png",
            files: ["app/routes/PIXEL.png.ts", "public/pixel.png"],
            methods: ["GET"],
          },
        },
      ]);
      expect(
        await refusals({
          "app/routes/pixel.png.ts": 'export function POST(): string { return "made"; }',
        }),
      ).toEqual([]);
      expect(await refusals({ "app/routes/[file].ts": get })).toEqual([]);
    }));

  it("interpreted HTTP handler modules refuse with their profile", () =>
    withRouting(ROUTING, async () => {
      const refusal = async (prologue: string) =>
        retainedFileRouteDiagnosticsV1(
          await coldOracle({
            "app/routes/api/users.ts": `${prologue}\n${get}`,
          }),
        ).map((row) => ({ code: row.code, params: row.repair.params }));
      expect(await refusal('"use interpreter";\n"use strict-profile";')).toEqual([
        {
          code: "KST_HTTP_HANDLER_PROFILE_UNSUPPORTED",
          params: {
            file: "app/routes/api/users.ts",
            reason: "strict-interpreted",
            methods: ["GET"],
            routeFiles: ["app/routes/api/users.ts"],
          },
        },
      ]);
      // Relaxed handlers declared by their route file and compiled handlers are served.
      expect(await refusal('"use interpreter";')).toEqual([]);
      expect(await refusal('"use esm";')).toEqual([]);
    }));

  it("a re-exported handler refuses at its interpreted declaring module, once for every route file", () =>
    withRouting(ROUTING, async () => {
      const diagnostics = retainedFileRouteDiagnosticsV1(
        await coldOracle({
          "app/handlers.ts": `"use interpreter";\n${get}\nexport function POST(): string { return "made"; }`,
          "app/routes/api/users.ts": 'export { GET, POST } from "../../handlers";',
          "app/routes/api/members.ts": 'export { GET } from "../../handlers";',
        }),
      ).map((row) => ({ code: row.code, params: row.repair.params }));
      expect(diagnostics).toEqual([
        {
          code: "KST_HTTP_HANDLER_PROFILE_UNSUPPORTED",
          params: {
            file: "app/handlers.ts",
            reason: "interpreted-indirect-export",
            methods: ["GET", "POST"],
            routeFiles: ["app/routes/api/members.ts", "app/routes/api/users.ts"],
          },
        },
      ]);
    }));

  it("an interpreted route file re-exporting a compiled handler refuses at the route file", () =>
    withRouting(ROUTING, async () => {
      const diagnostics = retainedFileRouteDiagnosticsV1(
        await coldOracle({
          "app/handlers.ts": `"use esm";\n${get}`,
          "app/routes/api/users.ts": '"use interpreter";\nexport { GET } from "../../handlers";',
        }),
      ).map((row) => ({ code: row.code, params: row.repair.params }));
      expect(diagnostics).toEqual([
        {
          code: "KST_HTTP_HANDLER_PROFILE_UNSUPPORTED",
          params: {
            file: "app/routes/api/users.ts",
            reason: "interpreted-indirect-export",
            methods: ["GET"],
            routeFiles: ["app/routes/api/users.ts"],
          },
        },
      ]);
    }));

  it("a project without routing does no route-directory work", async () => {
    FILE_ROUTE_TRACE.moduleFacts = 0;
    FILE_ROUTE_TRACE.inventories = 0;
    const h = await recovered("protocol");
    const attempt = await h.change({ "app/routes/api/users.ts": get });
    if (attempt.kind !== "prepared") throw new Error(`change ${attempt.kind}`);
    expect(retainedFileRouteInventoryV1(h.predecessor)).toBeNull();
    expect(retainedFileRouteInventoryV1(attempt.prepared.facts)).toBeNull();
    expect(retainedFileRouteDiagnosticsV1(attempt.prepared.facts)).toEqual([]);
    expect(FILE_ROUTE_TRACE).toEqual({ moduleFacts: 0, inventories: 0 });
  });
});

describe("file-page structure preparation", () => {
  const ROUTING: RoutingConfigurationV1 = { directory: "app/routes", pages: "files" };
  const SCOPE = "project-a";
  const ROOT =
    'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\n' +
    'import { pageRoutes } from "virtual:file-routes";\nexport const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n';
  const page = (name: string, text = name) =>
    `export default function ${name}() { return <p>${text}</p>; }\n`;
  const files = (replacements: Readonly<Record<string, string>> = {}): [string, string][] =>
    Object.entries({
      "app/router.ts": ROOT,
      "app/routes/index.tsx": page("Home"),
      "app/routes/users.tsx":
        "export default function Users(props: { children?: unknown }) { return <main>{props.children}</main>; }\n",
      "app/routes/users/[id].tsx": page("User"),
      ...replacements,
    })
      .filter(([, text]) => text.length > 0)
      .sort(([left], [right]) => (left < right ? -1 : 1));
  /** Structure and the generated-module resolution rows of one snapshot. */
  const bound = (facts: ColdFactSnapshot) => {
    const inventory = retainedFileRouteInventoryV1(facts)!.inventory;
    const pages = retainedFileRoutePagesV1(inventory, SCOPE);
    return {
      pages,
      generated: facts.resolutions.filter((row) => row.domain === "generated-module"),
    };
  };
  const counted = async <T>(run: () => Promise<T>) => {
    const counts: Record<string, number> = {};
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    global.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => {
        if (name.startsWith("file-routes.")) counts[name] = (counts[name] ?? 0) + amount;
      },
      span() {},
      mark() {},
    };
    try {
      return { value: await run(), counts };
    } finally {
      delete global.__karstWorkSinkV1;
    }
  };
  async function recovered(lane: "native" | "protocol") {
    const accepted = await materialFromSource(source(...files()), 0);
    const nativeBasis = await nativeRecoveryRequest(accepted, accepted, []);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    const recovery = await preparer.recover(
      lane === "native"
        ? { kind: "native-reconciliation", request: nativeBasis }
        : recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    if (recovery.kind !== "recovered") throw new Error(`recovery ${recovery.kind}`);
    const predecessor = recovery.recovered[0]!.facts;
    const change = async (replacements: Readonly<Record<string, string>>) => {
      const attempt = await preparer.prepare(
        lane === "native"
          ? await nativeObservation(nativeBasis, source(...files(replacements)), accepted.assets)
          : await replaceSourcePathsRequest(accepted, Object.entries(replacements)),
        new AbortController().signal,
      );
      if (attempt.kind !== "prepared") throw new Error(`change ${attempt.kind}`);
      return attempt.prepared;
    };
    return { preparer, predecessor, change };
  }
  const coldOracle = async (replacements: Readonly<Record<string, string>>) =>
    bound(
      (
        await deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: source(...files(replacements)),
            assets: assets(),
            derivationContext: context(),
          },
          new AbortController().signal,
        )
      ).facts,
    );

  it("binds the router root's generated imports to the generated-module domain with constant targets", async () => {
    const cold = await withRouting(ROUTING, () => coldOracle({}));
    expect(
      cold.generated.map((row) => [
        row.sourcePath,
        row.specifier,
        row.imported,
        row.status,
        row.targetPath,
      ]),
    ).toMatchObject([
      ["app/router.ts", "virtual:file-routes", null, "resolved", null],
      ["app/router.ts", "virtual:file-routes", "pageRoutes", "resolved", null],
    ]);
    expect(
      cold.generated.every(
        (row) => row.targetId === fileRouteGeneratedModuleTargetIdV1("virtual:file-routes"),
      ),
    ).toBe(true);
    expect(cold.pages.routes.map((row) => [row.role, row.file, row.fullPath])).toEqual([
      ["outlet", "virtual:file-routes", "/"],
      ["page", "app/routes/index.tsx", "/"],
      ["layout", "app/routes/users.tsx", "/users"],
      ["page", "app/routes/users/[id].tsx", "/users/:id"],
    ]);
    // Without file pages the same import is an installed-package query.
    const plain = (
      await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: source(...files()),
          assets: assets(),
          derivationContext: context(),
        },
        new AbortController().signal,
      )
    ).facts;
    expect(plain.resolutions.find((row) => row.specifier === "virtual:file-routes")?.domain).toBe(
      "installed-module",
    );
  });

  const ids = (pages: ReturnType<typeof bound>["pages"]) =>
    new Map(pages.routes.map((row) => [row.file, row.routeId]));
  const CONFIGURED = `export const route = { info: { record: "users" } };\n${page("User")}`;

  it.each(["native", "protocol"] as const)(
    "%s body and route-export edits keep the filename structure",
    (lane) =>
      withRouting(ROUTING, async () => {
        const h = await recovered(lane);
        const accepted = bound(h.predecessor);
        expect(accepted).toEqual(await coldOracle({}));

        // A page body edit keeps the inventory and the bound structure.
        const body = await counted(async () => {
          const prepared = await h.change({ "app/routes/index.tsx": page("Home", "welcome") });
          return { prepared, bound: bound(prepared.facts) };
        });
        expect(body.value.bound.pages).toBe(accepted.pages);
        expect(body.value.bound.generated).toEqual(accepted.generated);
        expect(body.counts).toEqual({ "file-routes.module-facts": 1 });
        h.preparer.releasePrepared(body.value.prepared);

        // Adding a page query is a body edit at filename level: ownership facts refresh, the
        // structure is reused.
        const QUERIED =
          'import { query } from "@solidjs/router";\nconst users = query(async () => ["a"], "users");\n' +
          "export default function Home() { return <p>{String(users)}</p>; }\n";
        const queried = await counted(async () => {
          const prepared = await h.change({ "app/routes/index.tsx": QUERIED });
          return { prepared, bound: bound(prepared.facts) };
        });
        expect(queried.value.bound.pages).toBe(accepted.pages);
        expect(queried.counts).toEqual({ "file-routes.module-facts": 1 });
        expect(
          retainedCurrentOwnerFactsV1(queried.value.prepared.facts, "app/routes/index.tsx"),
        ).not.toBe(retainedCurrentOwnerFactsV1(h.predecessor, "app/routes/index.tsx"));
        h.preparer.releasePrepared(queried.value.prepared);

        // Adding a route export re-derives that page's facts and its config flag;
        // the filename structure, ids and generated-module rows stay.
        const configured = await counted(async () => {
          const prepared = await h.change({ "app/routes/users/[id].tsx": CONFIGURED });
          return { prepared, bound: bound(prepared.facts) };
        });
        expect(configured.value.bound).toEqual(
          await coldOracle({ "app/routes/users/[id].tsx": CONFIGURED }),
        );
        expect(
          configured.value.bound.pages.routes.find(
            (row) => row.file === "app/routes/users/[id].tsx",
          ),
        ).toMatchObject({ config: true });
        expect(ids(configured.value.bound.pages)).toEqual(ids(accepted.pages));
        expect(configured.value.bound.generated).toEqual(accepted.generated);
        expect(configured.counts).toEqual({
          "file-routes.module-facts": 1,
          "file-routes.inventory-builds": 1,
          "file-routes.page-structure-builds": 1,
        });
        h.preparer.releasePrepared(configured.value.prepared);
      }),
  );

  it("native page addition, rename and structural edits agree with a cold derivation", () =>
    withRouting(ROUTING, async () => {
      const h = await recovered("native");
      const accepted = bound(h.predecessor);

      // A sibling page addition derives one module's facts and one structure; existing ids stay.
      const added = await counted(async () => {
        const prepared = await h.change({ "app/routes/about.tsx": page("About") });
        return { prepared, bound: bound(prepared.facts) };
      });
      expect(added.value.bound).toEqual(
        await coldOracle({ "app/routes/about.tsx": page("About") }),
      );
      expect(added.counts).toEqual({
        "file-routes.module-facts": 1,
        "file-routes.inventory-builds": 1,
        "file-routes.page-structure-builds": 1,
      });
      for (const [file, routeId] of ids(accepted.pages))
        expect(ids(added.value.bound.pages).get(file)).toBe(routeId);
      // The router root's resolution rows are unchanged: its import names a constant generated target.
      expect(added.value.bound.generated).toEqual(accepted.generated);
      h.preparer.releasePrepared(added.value.prepared);

      // Adding a layout with its child page, and a group directory, keep every existing id.
      for (const replacements of [
        {
          "app/routes/docs.tsx":
            "export default function Docs(props: { children?: unknown }) { return <main>{props.children}</main>; }\n",
          "app/routes/docs/intro.tsx": page("Intro"),
        },
        {
          "app/routes/(marketing)/pricing.tsx": page("Pricing"),
          "app/routes/(marketing)/about.tsx": page("About"),
        },
      ] as readonly Readonly<Record<string, string>>[]) {
        const prepared = await h.change(replacements);
        const preparedBound = bound(prepared.facts);
        expect(preparedBound).toEqual(await coldOracle(replacements));
        for (const [file, routeId] of ids(accepted.pages))
          expect(ids(preparedBound.pages).get(file)).toBe(routeId);
        h.preparer.releasePrepared(prepared);
      }
      const docs = bound(
        (
          await deriveColdProjectFacts(
            {
              recordStore: { readCatalogRecords: () => new Map() },
              source: source(
                ...files({
                  "app/routes/docs.tsx": "export default function Docs() { return null; }\n",
                  "app/routes/docs/intro.tsx": page("Intro"),
                }),
              ),
              assets: assets(),
              derivationContext: context(),
            },
            new AbortController().signal,
          )
        ).facts,
      );
      expect(
        docs.pages.routes.find((row) => row.file === "app/routes/docs/intro.tsx"),
      ).toMatchObject({
        fullPath: "/docs/intro",
        parentId: ids(docs.pages).get("app/routes/docs.tsx"),
      });

      // A rename changes the renamed page's id (current continuity policy) and no other.
      const renamed = await h.change({
        "app/routes/index.tsx": "",
        "app/routes/home.tsx": page("Home"),
      });
      const renamedBound = bound(renamed.facts);
      expect(renamedBound).toEqual(
        await coldOracle({ "app/routes/index.tsx": "", "app/routes/home.tsx": page("Home") }),
      );
      expect(ids(renamedBound.pages).get("app/routes/home.tsx")).not.toBe(
        ids(accepted.pages).get("app/routes/index.tsx"),
      );
      expect(ids(renamedBound.pages).get("app/routes/users.tsx")).toBe(
        ids(accepted.pages).get("app/routes/users.tsx"),
      );
      h.preparer.releasePrepared(renamed);

      // Removing a layout's only child turns the layout into a page: a structural edit.
      const structural = await h.change({ "app/routes/users/[id].tsx": "" });
      expect(bound(structural.facts)).toEqual(
        await coldOracle({ "app/routes/users/[id].tsx": "" }),
      );
      expect(
        bound(structural.facts).pages.routes.find((row) => row.file === "app/routes/users.tsx")
          ?.role,
      ).toBe("page");
      h.preparer.releasePrepared(structural);
    }));
});

describe("cold project revision preparer", () => {
  it("reports exact owner lookup work on every semantic inventory mutation arm", () => {
    const empty = buildSemanticInventoryV1<{ readonly value: number }>("work-fixture-v1", []);
    const measure = () => {
      const counts = { ...emptySemanticInventoryWork() };
      return {
        counts,
        observe: (operation: keyof typeof counts) => {
          counts[operation] += 1;
        },
      };
    };
    const mutation = (rows: readonly { readonly value: number }[]) => ({
      owner: "app/main.ts",
      provenanceId: "content:a",
      rows,
      reasons: [{ kind: "source-content" as const, owner: "app/main.ts" }],
    });

    const creationWork = measure();
    const created = updateSemanticInventoryOwnerV1(
      empty,
      mutation(Object.freeze([{ value: 1 }])),
      creationWork.observe,
    );
    expect(creationWork.counts).toEqual({
      inventoryOwnerLookups: 1,
      inventoryRowsRead: 1,
      inventoryRowsHashed: 1,
      inventoryPathHashes: 1,
      inventoryNodeHashes: 1,
      inventoryNodesRead: 0,
      inventoryNodesReused: 0,
      inventoryNodesWritten: 1,
      inventoryChildSlotsRead: 0,
      inventoryComparisons: 0,
    });

    const identicalWork = measure();
    expect(
      updateSemanticInventoryOwnerV1(
        created,
        mutation(Object.freeze([{ value: 1 }])),
        identicalWork.observe,
      ),
    ).toBe(created);
    expect(identicalWork.counts).toEqual({
      inventoryOwnerLookups: 1,
      inventoryRowsRead: 1,
      inventoryRowsHashed: 1,
      inventoryPathHashes: 1,
      inventoryNodeHashes: 1,
      inventoryNodesRead: 1,
      inventoryNodesReused: 1,
      inventoryNodesWritten: 1,
      inventoryChildSlotsRead: 0,
      inventoryComparisons: 1,
    });

    const deletionWork = measure();
    const deleted = updateSemanticInventoryOwnerV1(
      created,
      mutation(Object.freeze([])),
      deletionWork.observe,
    );
    expect(deletionWork.counts).toEqual({
      inventoryOwnerLookups: 1,
      inventoryRowsRead: 0,
      inventoryRowsHashed: 0,
      inventoryPathHashes: 1,
      inventoryNodeHashes: 0,
      inventoryNodesRead: 1,
      inventoryNodesReused: 0,
      inventoryNodesWritten: 0,
      inventoryChildSlotsRead: 0,
      inventoryComparisons: 1,
    });

    const absentDeletionWork = measure();
    expect(
      updateSemanticInventoryOwnerV1(
        deleted,
        mutation(Object.freeze([])),
        absentDeletionWork.observe,
      ),
    ).toBe(deleted);
    expect(absentDeletionWork.counts).toEqual({
      inventoryOwnerLookups: 1,
      inventoryRowsRead: 0,
      inventoryRowsHashed: 0,
      inventoryPathHashes: 1,
      inventoryNodeHashes: 0,
      inventoryNodesRead: 0,
      inventoryNodesReused: 0,
      inventoryNodesWritten: 0,
      inventoryChildSlotsRead: 0,
      inventoryComparisons: 0,
    });

    const refusalWork = measure();
    expect(() =>
      updateSemanticInventoryOwnerV1(
        created,
        {
          ...mutation(Object.freeze([{ value: 2 }])),
          reasons: Object.freeze([]),
        },
        refusalWork.observe,
      ),
    ).toThrow("semantic inventory update requires exact typed owner invalidation");
    expect(refusalWork.counts).toEqual(emptySemanticInventoryWork());

    const failureWork = measure();
    expect(() =>
      updateSemanticInventoryOwnerV1(
        created,
        mutation(Object.freeze([{ value: 2 }])),
        (operation) => {
          failureWork.observe(operation);
          if (operation === "inventoryNodesRead") throw new Error("observer failure");
        },
      ),
    ).toThrow("observer failure");
    expect(failureWork.counts).toEqual({
      ...emptySemanticInventoryWork(),
      inventoryOwnerLookups: 1,
      inventoryPathHashes: 1,
      inventoryNodesRead: 1,
    });
  });

  it("schedules owner and dependency invalidations to a fixed point", () => {
    const scheduled = scheduleInvalidationV1(
      ["app/leaf.ts"],
      ["public/pixel.png"],
      [
        { from: "app/middle.ts", to: "app/leaf.ts", kind: "module" },
        { from: "app/root.ts", to: "app/middle.ts", kind: "module" },
      ],
    );
    expect(scheduled.map((item) => item.owner)).toEqual([
      "app/leaf.ts",
      "app/middle.ts",
      "app/root.ts",
      "public/pixel.png",
    ]);
    expect(scheduled.find((item) => item.owner === "app/root.ts")?.reasons).toContainEqual({
      kind: "dependency",
      owner: "app/root.ts",
      dependency: "app/middle.ts",
      dependencyKind: "module",
    });
  });

  it("seeds changed call endpoints without propagating unchanged endpoint imports", () => {
    const edges = [
      { from: "app/a.ts", to: "app/b.ts", kind: "module" },
      { from: "app/a.ts", to: "app/c.ts", kind: "module" },
      { from: "app/b-consumer.ts", to: "app/b.ts", kind: "module" },
      { from: "app/c-consumer.ts", to: "app/c.ts", kind: "module" },
    ] as const;
    const targets = {
      semanticCallTargetsBefore: (owner: string) =>
        owner === "app/a.ts" ? [{ owner: "app/b.ts", identity: "b:function" }] : [],
      semanticCallTargetsAfter: (owner: string) =>
        owner === "app/a.ts" ? [{ owner: "app/c.ts", identity: "c:function" }] : [],
    };
    const endpointOnly = scheduleInvalidationV1(["app/a.ts"], [], edges, targets);
    expect(endpointOnly.map((item) => item.owner)).toEqual(["app/a.ts", "app/b.ts", "app/c.ts"]);

    const withChangedEndpoint = scheduleInvalidationV1(
      ["app/a.ts", "app/b.ts"],
      [],
      edges,
      targets,
    );
    expect(withChangedEndpoint.map((item) => item.owner)).toEqual([
      "app/a.ts",
      "app/b-consumer.ts",
      "app/b.ts",
      "app/c.ts",
    ]);
  });

  // Call targets are keyed by declaration, not span: shifting the callee's declaration changes no
  // caller's call identity, while calling another declaration does.
  it("keys semantic call targets by declaration, not by span", async () => {
    const caller = (name: string) =>
      `import { ${name} } from "./b"; export const current = ${name}();`;
    const callee =
      "export function value(): number { return 1; }\nexport function other(): number { return 2; }";
    const derive = (
      files: readonly [string, string][],
      predecessorFacts?: ColdFactSnapshot,
      changed?: readonly string[],
    ) =>
      deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: source(...files),
          assets: Object.freeze({ revision: 1, assets: Object.freeze([]) }),
          derivationContext: context(),
          ...(predecessorFacts === undefined
            ? {}
            : { predecessorFacts, changedSourcePaths: changed, changedAssetPaths: [] }),
        },
        new AbortController().signal,
      );
    const opening = await derive([
      ["app/a.ts", caller("value")],
      ["app/b.ts", callee],
    ]);
    const semanticReasons = (facts: ColdFactSnapshot) =>
      (retainedInvalidationScheduleV1(facts) ?? []).flatMap((item) =>
        item.reasons.filter((reason) => reason.kind === "semantic-reference"),
      );
    const shifted = await derive(
      [
        ["app/a.ts", caller("value")],
        ["app/b.ts", `export const pad = 0;\n${callee}`],
      ],
      opening.facts,
      ["app/b.ts"],
    );
    expect(retainedInvalidationScheduleV1(shifted.facts)?.map((item) => item.owner)).toEqual([
      "app/a.ts",
      "app/b.ts",
    ]);
    expect(semanticReasons(shifted.facts)).toEqual([]);
    const retargeted = await derive(
      [
        ["app/a.ts", caller("other")],
        ["app/b.ts", callee],
      ],
      opening.facts,
      ["app/a.ts"],
    );
    expect(semanticReasons(retargeted.facts)).toEqual([
      { kind: "semantic-reference", owner: "app/b.ts", source: "app/a.ts" },
    ]);
  });

  it("requeues a terminal call endpoint when a later dependency reaches it", () => {
    const scheduled = scheduleInvalidationV1(
      [],
      [],
      [
        { from: "app/b.ts", to: "app/b-middle.ts", kind: "module" },
        { from: "app/b-middle.ts", to: "app/b-leaf.ts", kind: "module" },
        { from: "app/b-consumer.ts", to: "app/b.ts", kind: "module" },
      ],
      {
        seeds: [
          { kind: "semantic-reference", owner: "app/b.ts", source: "app/a.ts" },
          { kind: "source-content", owner: "app/b-leaf.ts" },
        ],
      },
    );
    expect(scheduled.map((item) => item.owner)).toEqual([
      "app/b-consumer.ts",
      "app/b-leaf.ts",
      "app/b-middle.ts",
      "app/b.ts",
    ]);
    expect(scheduled.find((item) => item.owner === "app/b.ts")?.reasons).toContainEqual({
      kind: "dependency",
      owner: "app/b.ts",
      dependency: "app/b-middle.ts",
      dependencyKind: "module",
    });
  });

  it("uses an independent cold oracle that catches a missing warm closure owner", async () => {
    const result = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          ["app/leaf.ts", "export const value = 1;"],
          ["app/root.ts", 'import { value } from "./leaf"; export const root = value;'],
        ),
        assets: Object.freeze({ revision: 1, assets: Object.freeze([]) }),
        derivationContext: context(),
        changedSourcePaths: ["app/leaf.ts"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    const coldOwners = coldAffectedClosureOracleV1(["app/leaf.ts"], result.facts.dependencies);
    const mutantWarmOwners = scheduleInvalidationV1(["app/leaf.ts"], [], result.facts.dependencies)
      .map((item) => item.owner)
      .filter((owner) => owner !== "app/root.ts");
    const mutantWarmRoot = hashCanonicalId(
      "b3:",
      E.encode(`affected-closure\0${JSON.stringify(mutantWarmOwners)}`),
    );

    expect(coldOwners).toEqual(["app/leaf.ts", "app/root.ts"]);
    expect(result.facts.impact.affectedPaths).toEqual(coldOwners);
    expect(result.facts.roots.affectedClosureRoot).not.toBe(mutantWarmRoot);
  });

  it("repairs known Solid and catalog imports with the production catalog membership", async () => {
    const result = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source([
          "app/main.tsx",
          [
            "const [count, setCount] = createSignal(0);",
            "export function App(props: {}) {",
            "  return <Button>Count {count()}</Button>;",
            "}",
            "",
          ].join("\n"),
        ]),
        assets: Object.freeze({ revision: 1, assets: Object.freeze([]) }),
        derivationContext: context(),
        autoRepair: true,
      },
      new AbortController().signal,
    );

    expect(result.facts.derived.files[0]!.imports).toEqual(
      expect.arrayContaining([
        { local: "createSignal", imported: "createSignal", specifier: "solid-js" },
        { local: "Button", imported: "Button", specifier: "karst/catalog" },
      ]),
    );
    // The repair is accepted only after its inserted import lines
    // are derived again, so the project carries authored imports, not pending
    // synthetic rewrite authority.
    expect(result.facts.derived.rewrites).toEqual([]);
    const acceptedText = new TextDecoder().decode(result.facts.source.source.files[0]!.bytes);
    expect(acceptedText).toContain('import { Button } from "karst/catalog";');
    expect(acceptedText).toContain('import { createSignal } from "solid-js";');
    const roster = deriveAuthoredSiteRoster(result.facts.derived, {
      sessionId: "session",
      walEpoch: "wal",
      seq: 0,
      projectId: result.facts.normalized.revision.normalizedProjectRevisionId,
    });
    expect(roster.rows).toContainEqual(
      expect.objectContaining({
        kind: "declaration",
        nfKind: "ImportDecl",
        declarations: expect.arrayContaining([
          expect.objectContaining({
            modulePath: "app/main.tsx",
            localName: "Button",
          }),
        ]),
      }),
    );
  });

  it("removes rewrite journal rows when a resolution-path deletion removes their file", async () => {
    const main = [
      'import { helper } from "./helper";',
      "const cleanup = onCleanup;",
      "void helper;",
      "void cleanup;",
    ].join("\n");
    const helper = "export const helper = 1;";
    const original = source(["app/main.ts", main], ["app/helper.ts", helper]);
    const accepted = await materialFromSource(original, 0, undefined, undefined, true);
    const preparer = createColdProjectRevisionPreparer(provider(accepted), { autoRepair: true });
    await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    const template = await replaceSourceRequest(accepted, main);
    if (template.kind !== "project-source") return;
    const mainFile = accepted.source.files.find((file) => file.path === "app/main.ts")!;
    const attempt = await preparer.prepare(
      {
        ...template,
        change: {
          ...template.change,
          changes: [
            {
              operation: "remove-source-unit",
              path: "app/main.ts",
              expectedContentHash: await sourceContentHash(mainFile.bytes),
            },
          ],
        },
      } as unknown as PreparationRequest,
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    expect(attempt.prepared.facts.derived.rewrites).toEqual([]);
    expect(attempt.prepared.facts.derived.files.map((file) => file.path)).toEqual([
      "app/helper.ts",
    ]);
  });

  it("binds the complete derivation context into fact identity", async () => {
    const input = {
      source: source(["app/main.ts", "export const value = 1;"]),
      assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
    };
    const first = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        ...input,
        derivationContext: context(1),
      },
      new AbortController().signal,
    );
    const second = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        ...input,
        derivationContext: context(2),
      },
      new AbortController().signal,
    );
    expect(first.facts.derivationContextId).not.toBe(second.facts.derivationContextId);
    expect(first.facts.projectFactSnapshotId).not.toBe(second.facts.projectFactSnapshotId);
  });

  it("returns deeply immutable derived maps and nodes", async () => {
    const result = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(["app/main.ts", "export function value() { return 1; }"]),
        assets: Object.freeze({ revision: 1, assets: Object.freeze([]) }),
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    const module = result.facts.derived.files[0]!.module;
    expect(() => (module.fnNodes as Map<string, unknown>).set("mutated", {})).toThrow();
    expect(Object.isFrozen([...module.fnNodes.values()][0])).toBe(true);
    expect(result.facts.semanticUnits).toHaveLength(1);
    const semanticUnit = result.facts.semanticUnits[0]!;
    expect(isAuthenticSemanticProjectUnitFactsV1(semanticUnit)).toBe(true);
    const retainedBytes = semanticUnit.bytes;
    retainedBytes.fill(0);
    expect(new TextDecoder().decode(semanticUnit.bytes)).toBe(
      "export function value() { return 1; }",
    );
    expect(
      isAuthenticSemanticProjectUnitFactsV1({
        ...semanticUnit,
      }),
    ).toBe(false);
  });

  // A function's or component's public summary is its header: no importer derivation reads a body,
  // and the type checker, which reads an inferred return type, takes its scope from the schedule.
  // A function whose return may carry a Solid primitive keeps its body: an importer's capture of
  // `const [a, b] = useX()` reads it.
  it("keeps function and component bodies out of public summaries", async () => {
    const summary = async (text: string, path = "app/main.ts") =>
      (
        await deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: source([path, text]),
            assets: { revision: 1, assets: [] },
            derivationContext: context(),
          },
          new AbortController().signal,
        )
      ).facts.semanticUnits[0]!.declarations.find((row) => row.exported)!.publicSummaryId;
    const same = async (left: string, right: string, path?: string) =>
      expect(await summary(left, path)).toBe(await summary(right, path));
    const differs = async (left: string, right: string, path?: string) =>
      expect(await summary(left, path)).not.toBe(await summary(right, path));

    await same(
      "export function value() { return 1; }",
      'export function value() { const x = "changed"; return x.length; }',
    );
    await same(
      "export function value(): number { return 1; }",
      "export function value(): number { return 2; }",
    );
    await same(
      "export function Button() { return <p>a</p>; }",
      "export function Button() { const label = 'b'; return <p>{label}</p>; }",
      "app/main.tsx",
    );
    await same(
      "export const Button = () => <p>a</p>;",
      "export const Button = () => <p>b</p>;",
      "app/main.tsx",
    );
    const base = "export function value(x: number) { return 1; }";
    await differs(base, "export function value(x: string) { return 1; }");
    await differs(base, "export function value(x: number): number { return 1; }");
    await differs(base, "export function value<T>(x: number) { return 1; }");
    await differs(base, "export async function value(x: number) { return 1; }");
    await differs(base, 'export function value(x: number) { "use server"; return 1; }');
    const hook = (body: string) =>
      `import { createSignal } from "solid-js";\nexport function useCount() { ${body} }\n`;
    await differs(hook("return createSignal(0);"), hook("return createSignal(1);"));
    await differs(hook("return createSignal(0);"), hook("createSignal(0); return [0, 0];"));
  });

  it("keeps the project id across layout-only edits of an imported declaration", async () => {
    const projectId = async (lib: string) =>
      (
        await deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: source(
              ["app/lib.tsx", lib],
              [
                "app/main.tsx",
                'import { make } from "./lib";\nexport function App() { return <p>{make()}</p>; }\n',
              ],
            ),
            assets: { revision: 1, assets: [] },
            derivationContext: context(),
          },
          new AbortController().signal,
        )
      ).facts.normalized.revision.normalizedProjectRevisionId;
    const same = async (left: string, right: string) =>
      expect(await projectId(right)).toBe(await projectId(left));
    const differs = async (left: string, right: string) =>
      expect(await projectId(right)).not.toBe(await projectId(left));

    await same(
      "export function make() { return 1; }",
      "export function make() {\n  return   1;\n}",
    );
    await same(
      "export function make(): number { return 1; }",
      "export function make( ):  number { return 1; }",
    );
    await same("export const make = () => 1;", "export  const make =\n  () =>   1;");
    await same(
      "export function make() { return <b>a b</b>; }",
      "export function make() {\n  return <b>\n    a b\n  </b>;\n}",
    );
    await differs("export function make() { return 1; }", "export function make() { return 2; }");
    await same(
      "export function make() { return 1; }",
      "export function make() { /* one */ return 1; }",
    );
    await same("export const make = 'value';", 'export const make = "value";');
    await differs(
      "export function make() { return `a b`; }",
      "export function make() { return `a  b`; }",
    );
    // Solid's compiler collapses every whitespace run in JSX text, so both render `a b`.
    await same(
      "export function make() { return <b>a b</b>; }",
      "export function make() { return <b>a  b</b>; }",
    );
    await differs(
      "export function make() { return <b>a b</b>; }",
      "export function make() { return <b>ab</b>; }",
    );
  });

  it("canonicalizes module import order including Router query and action", async () => {
    const authored = [
      'import { query, action } from "@solidjs/router"; import { z } from "./z";',
      'import { z } from "./z"; import { action, query } from "@solidjs/router";',
    ];
    const results = await Promise.all(
      authored.map((line) =>
        deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: source(
              ["app/main.ts", `${line} export const value = [z, query, action];`],
              ["app/z.ts", "export const z = 1;"],
            ),
            assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
            derivationContext: context(),
          },
          new AbortController().signal,
        ),
      ),
    );
    const imports = results.map((result) => {
      const node = result.facts.normalized.nodes.find(
        (candidate) =>
          candidate.kind === "leaf" &&
          candidate.value.kind === "module" &&
          candidate.value.path === "app/main.ts",
      );
      return node?.kind === "leaf" && node.value.kind === "module" ? node.value.imports : [];
    });
    expect(imports[0]).toEqual(imports[1]);
    expect(imports[0].map((row) => `${row.specifier}:${row.imported}:${row.local}`)).toEqual([
      "./z.ts:z:z",
      "@solidjs/router:query:query",
      "@solidjs/router:action:action",
    ]);
  });

  it("records unresolved local candidates instead of aborting", async () => {
    const result = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          ["app/main.ts", 'import { missing } from "./missing"; export const value = missing;'],
          ["app/missing.ts", "export const candidate = 1;"],
        ),
        assets: Object.freeze({ revision: 1, assets: Object.freeze([]) }),
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    expect(result.facts.resolutions).toContainEqual(
      expect.objectContaining({
        domain: "project-module",
        status: "missing",
        specifier: "./missing.ts",
        candidates: ["candidate"],
      }),
    );
    expect(result.facts.diagnostics[0]).toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      fault: "user",
    });
    const missingPath = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source([
          "app/main.ts",
          'import { value } from "./future"; export const current = value;',
        ]),
        assets: Object.freeze({ revision: 1, assets: Object.freeze([]) }),
        derivationContext: context(),
        changedSourcePaths: ["app/future.ts"],
      },
      new AbortController().signal,
    );
    expect(missingPath.facts.resolutions[0]).toMatchObject({
      status: "missing",
      candidates: ["app/future.ts", "app/future.tsx"],
    });
    expect(missingPath.facts.dependencies).toContainEqual({
      from: "app/main.ts",
      to: "app/future.ts",
      kind: "module",
    });
    expect(missingPath.facts.impact.affectedPaths).toEqual(["app/future.ts", "app/main.ts"]);
    const created = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          ["app/main.ts", 'import { value } from "./future"; export const current = value;'],
          ["app/future.ts", "export const value = 1;"],
        ),
        assets: Object.freeze({ revision: 1, assets: Object.freeze([]) }),
        derivationContext: context(),
        changedSourcePaths: ["app/future.ts"],
      },
      new AbortController().signal,
    );
    expect(created.facts.impact.affectedPaths).toEqual(["app/future.ts", "app/main.ts"]);
    const deleted = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source([
          "app/main.ts",
          'import { value } from "./future"; export const current = value;',
        ]),
        assets: Object.freeze({ revision: 1, assets: Object.freeze([]) }),
        derivationContext: context(),
        changedSourcePaths: ["app/future.ts"],
      },
      new AbortController().signal,
    );
    expect(deleted.facts.impact.affectedPaths).toContain("app/main.ts");
  });

  it("rejects executable artifact pins at the cold-oracle type and runtime boundary", async () => {
    // oxlint-disable-next-line eslint/no-constant-condition -- type-only check that never runs
    if (false) {
      // @ts-expect-error cold semantic derivation cannot accept executable artifact pins
      void deriveColdSemanticProject([], { artifactPins: [] });
    }
    await expect(deriveColdSemanticProject([], { artifactPins: [] } as never)).rejects.toThrow(
      /artifact pins/u,
    );
    await expect(
      deriveColdSemanticProject([], Object.create({ artifactPins: [] }) as never),
    ).rejects.toThrow(/artifact pins/u);
  });

  it("prepares an opening with complete source, assets, normalized material, and no predecessor", async () => {
    const preparer = createColdProjectRevisionPreparer(provider(null));
    resetSourceViewTrace();
    SOURCE_VIEW_TRACE.enabled = true;
    let attempt: Awaited<ReturnType<typeof preparer.prepare>>;
    try {
      attempt = await preparer.prepare(
        {
          kind: "project-opening",
          source: source(
            ["app/main.ts", "export function value(): number { return 1; }"],
            ["styles/app.css", ".app { color: red; }"],
          ),
          assets: assets(),
          derivationContext: context(),
        },
        new AbortController().signal,
      );
    } finally {
      SOURCE_VIEW_TRACE.enabled = false;
    }
    expectActualSourceViewWork(attempt);
    expect(attempt.work.contentProjection.sourceViewRowsRead).toBeGreaterThan(4);
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    expect(attempt.prepared.occurrenceRequest.kind).toBe("opening");
    expect(attempt.prepared.correspondence).toEqual({ kind: "opening" });
    expect(attempt.prepared.facts.source.source.files).toHaveLength(2);
    expect(attempt.prepared.facts.assets.saved).toHaveLength(1);
    expect(attempt.prepared.facts.normalized.revision.leafCount).toBe(3);
    expect(
      // Material rows are ordered by content id, so the kind order is incidental.
      attempt.prepared.facts.normalized.material.map((row) => row.kind).sort(),
    ).toEqual(["module", "stylesheet"]);
    expect(attempt.work).toMatchObject({
      mode: "cold",
      coldReason: "project-opening",
      changedSourceUnits: 2,
      changedAssetUnits: 1,
      parsedSourceUnits: 2,
      normalizedLeavesWritten: 3,
      contentProjection: {
        sourceUnitsEnumerated: 2,
        assetUnitsEnumerated: 2,
        sourceUnitsHashed: 2,
        assetUnitsHashed: 1,
      },
    });
  });

  it("keeps one normalized material row for files with equal normalized content", async () => {
    // BUG-018: two unimported stylesheets with equal normalized CSS gave the opening
    // publication two rows with one id, and accepted history refused it with KST_AUTHORING_COORDINATION_FAILED.
    const css = ".same {}\n.same {}\n";
    const module = "const same = 1;";
    const opening = source(
      ["app/a.ts", module],
      ["app/b.ts", module],
      ["src/ambiguous.css", `/* note */\n${css}`],
      ["src/unused.css", css],
    );
    const accepted = await materialFromSource(opening, 0);
    const rows = (value: {
      readonly material: readonly { readonly kind: string; readonly id: string }[];
    }) => value.material.map((row) => `${row.kind}:${row.id}`);
    expect(rows(accepted.normalized)).toHaveLength(2);
    expect(accepted.normalized.revision.leafCount).toBe(5);

    const advancing = advancingProvider(accepted);
    const preparer = createColdProjectRevisionPreparer(advancing);
    await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    const cold = async (...files: readonly [string, string][]) =>
      (
        await deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: source(...files),
            assets: accepted.assets,
            derivationContext: context(),
          },
          new AbortController().signal,
        )
      ).facts.normalized;

    // Editing one file of each pair keeps the row the other file still uses.
    const edited = await preparer.prepare(
      await replaceSourcePathsRequest(accepted, [
        ["app/a.ts", "const same = 2;"],
        ["src/unused.css", ".next {}\n"],
      ]),
      new AbortController().signal,
    );
    expect(edited.kind).toBe("prepared");
    if (edited.kind !== "prepared") return;
    const editedCold = await cold(
      ["app/a.ts", "const same = 2;"],
      ["app/b.ts", module],
      ["src/ambiguous.css", `/* note */\n${css}`],
      ["src/unused.css", ".next {}\n"],
    );
    expect(rows(edited.prepared.facts.normalized)).toEqual(rows(editedCold));
    expect(edited.prepared.facts.normalized.revision.normalizedProjectRevisionId).toBe(
      editedCold.revision.normalizedProjectRevisionId,
    );

    // Removing the last file of a shared row drops that row.
    const next = acceptPreparedSuccessor(edited);
    advancing.advance(next);
    preparer.retainAccepted(edited.prepared, next.accepted);
    const template = await replaceSourceRequest(next, module);
    if (template.kind !== "project-source") throw new TypeError("expected project-source template");
    const removed = await preparer.prepare(
      {
        ...template,
        change: {
          ...template.change,
          changes: await Promise.all(
            ["app/b.ts", "src/ambiguous.css"].map(async (path) => ({
              operation: "remove-source-unit",
              path,
              expectedContentHash: await sourceContentHash(
                next.source.files.find((file) => file.path === path)!.bytes,
              ),
            })),
          ),
        },
      } as unknown as PreparationRequest,
      new AbortController().signal,
    );
    expect(removed.kind).toBe("prepared");
    if (removed.kind !== "prepared") return;
    const removedCold = await cold(
      ["app/a.ts", "const same = 2;"],
      ["src/unused.css", ".next {}\n"],
    );
    expect(rows(removed.prepared.facts.normalized)).toEqual(rows(removedCold));
    expect(removed.prepared.facts.normalized.revision.normalizedProjectRevisionId).toBe(
      removedCold.revision.normalizedProjectRevisionId,
    );
  });

  it("is deterministic and owns source, asset, and normalized material bytes", async () => {
    const inputSource = source(["app/main.ts", "export function value(): number { return 1; }"]);
    const inputAssets = assets();
    const first = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: inputSource,
        assets: inputAssets,
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    const second = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: inputSource,
        assets: inputAssets,
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    expect(first.facts.projectFactSnapshotId).toBe(second.facts.projectFactSnapshotId);
    const sourceBytes = first.facts.source.source.files[0]!.bytes;
    const assetBytes = first.facts.assets.complete.assets[0]!.bytes;
    const normalizedBytes = first.facts.normalized.material[0]!.bytes;
    sourceBytes[0] = 0;
    assetBytes[0] = 0;
    normalizedBytes[0] = 0;
    expect(first.facts.source.source.files[0]!.bytes[0]).not.toBe(0);
    expect(first.facts.assets.complete.assets[0]!.bytes[0]).not.toBe(0);
    expect(first.facts.normalized.material[0]!.bytes[0]).not.toBe(0);
  });

  it("derives real resolution, dependency, impact, query, and Router inventories", async () => {
    const result = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          [
            "app/main.ts",
            'import "../styles/app.css"; import { value } from "./value"; export function read(): number { return value(); }',
          ],
          ["app/value.ts", "export function value(): number { return 1; }"],
          ["styles/app.css", ".app { color: red; }"],
        ),
        assets: Object.freeze({ revision: 1, assets: Object.freeze([]) }),
        derivationContext: context(),
        changedSourcePaths: Object.freeze(["app/value.ts"]),
      },
      new AbortController().signal,
    );
    expect(result.facts.resolutions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourcePath: "app/main.ts",
          specifier: "./value.ts",
          targetPath: "app/value.ts",
        }),
      ]),
    );
    expect(result.facts.dependencies).toContainEqual({
      from: "app/main.ts",
      to: "app/value.ts",
      kind: "module",
    });
    expect(result.facts.dependencies).toContainEqual({
      from: "app/main.ts",
      to: "styles/app.css",
      kind: "stylesheet",
    });
    expect(result.facts.impact.affectedPaths).toEqual(["app/main.ts", "app/value.ts"]);
    expect(result.facts.queries).toEqual([]);
    expect(result.facts.routerActions).toEqual([]);
  });

  it("retains native query and Router action use sites before artifact projection", async () => {
    const text =
      'import { query, action } from "@solidjs/router"; async function load(): Promise<number> { "use server"; return 1; } export const item = query(load, "item"); export const save = action(load); export function App() { const value = item(); return <button onClick={save}>{value}</button>; }';
    const result = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(["app/main.tsx", text]),
        assets: Object.freeze({ revision: 1, assets: Object.freeze([]) }),
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    expect(result.facts.queries).toEqual([
      expect.objectContaining({
        path: "app/main.tsx",
        declaration: {
          kind: "decl",
          key: { modulePath: "app/main.tsx", localName: "item" },
          within: [],
        },
        queryKey: { kind: "literal", value: "item" },
      }),
    ]);
    expect(result.facts.routerActions).toEqual([
      expect.objectContaining({
        path: "app/main.tsx",
        declaration: {
          kind: "decl",
          key: { modulePath: "app/main.tsx", localName: "save" },
          within: [],
        },
      }),
    ]);
    expect(result.facts.queries[0]!.uses).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "invocation" })]),
    );
    expect(result.facts.routerActions[0]!.uses).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "binding" })]),
    );
    expect("nativeRouterQueries" in result.facts.derived).toBe(false);
    const changed = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(["app/main.tsx", text.replace('"item"', '"changed"')]),
        assets: Object.freeze({ revision: 1, assets: Object.freeze([]) }),
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    const removed = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(["app/main.tsx", "export function App() { return <button />; }"]),
        assets: Object.freeze({ revision: 1, assets: Object.freeze([]) }),
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    expect(changed.facts.queries[0]!.id).not.toBe(result.facts.queries[0]!.id);
    expect(changed.facts.roots.queryUseSiteRoot).not.toBe(result.facts.roots.queryUseSiteRoot);
    expect(removed.facts.queries).toEqual([]);
    expect(removed.facts.routerActions).toEqual([]);
  });

  it("resolves cross-module Router action calls and JSX bindings", async () => {
    const result = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          [
            "app/actions.ts",
            'import { action } from "@solidjs/router"; async function saveImpl(): Promise<number> { "use server"; return 1; } export const save = action(saveImpl);',
          ],
          [
            "app/main.tsx",
            'import { save } from "./actions"; export function App() { save(); return <button onClick={save}>Save</button>; }',
          ],
        ),
        assets: Object.freeze({ revision: 1, assets: Object.freeze([]) }),
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    expect(result.facts.routerActions).toEqual([
      expect.objectContaining({
        path: "app/actions.ts",
        declaration: {
          kind: "decl",
          key: { modulePath: "app/actions.ts", localName: "save" },
          within: [],
        },
      }),
    ]);
    expect(result.facts.routerActions[0]!.uses).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "invocation", path: "app/main.tsx" }),
        expect.objectContaining({ kind: "binding", path: "app/main.tsx" }),
      ]),
    );
  });

  it("returns cancelled without publishing when already aborted", async () => {
    resetContentIndexTrace();
    const controller = new AbortController();
    controller.abort();
    const attempt = await createColdProjectRevisionPreparer(provider(null)).prepare(
      {
        kind: "project-opening",
        source: source(["app/main.ts", "export function value(): number { return 1; }"]),
        assets: assets(),
        derivationContext: context(),
      },
      controller.signal,
    );
    expect(attempt.kind).toBe("cancelled");
    expect(attempt.work.parsedSourceUnits).toBe(0);
    expectActualResolutionWork(attempt);
  });

  it("preserves parse diagnostics and attempted work on refusal", async () => {
    resetContentIndexTrace();
    const attempt = await withResolutionInputTrace(() =>
      createColdProjectRevisionPreparer(provider(null)).prepare(
        {
          kind: "project-opening",
          source: source(["app/main.ts", "export namespace Value {}"]),
          assets: Object.freeze({ revision: 1, assets: Object.freeze([]) }),
          derivationContext: context(),
        },
        new AbortController().signal,
      ),
    );
    expect(attempt.kind).toBe("refused");
    if (attempt.kind !== "refused") return;
    expect(attempt.diagnostics[0]).toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      fault: "user",
    });
    expect(attempt.work.parsedSourceUnits).toBe(1);
    expect(attempt.work.candidateSourceUnitsScanned).toBe(0);
    expectActualResolutionWork(attempt);
  });

  it("maps re-exports at the import-node query seam while NF remains fail closed", async () => {
    const norm = await normalizeProjectModules(
      [
        { path: "app/barrel.ts", source: 'export { value } from "./value";\n' },
        { path: "app/value.ts", source: "export const value = 1;\n" },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const barrel = norm.files.find((file) => file.path === "app/barrel.ts")!;
    // The named row, and the whole-statement row cold derivation also resolves. A re-export binds
    // no local, so its named row never matches an import binding of the same local.
    expect(
      resolutionOwnerInputsV1("app/barrel.ts", {
        path: barrel.path,
        module: { nf: barrel.nf },
        imports: barrel.imports,
      } as never),
    ).toEqual([
      {
        sourcePath: "app/barrel.ts",
        specifier: "./value.ts",
        imported: null,
        local: null,
      },
      {
        sourcePath: "app/barrel.ts",
        specifier: "./value.ts",
        imported: "value",
        local: null,
      },
    ]);
    for (const [text, code] of [
      // Named re-exports are admitted; a renamed one stays outside the flat export surface.
      ['export { value as relayed } from "./value";', "KST_IMPORT_EXPORT_FORM_UNSUPPORTED"],
      // A side-effect project import is admitted as its own node.
      ['import "./value"; export const retained = 1;', null],
    ] as const) {
      const attempt = await createColdProjectRevisionPreparer(provider(null)).prepare(
        {
          kind: "project-opening",
          source: source(["app/barrel.ts", text], ["app/value.ts", "export const value = 1;"]),
          assets: Object.freeze({ revision: 1, assets: Object.freeze([]) }),
          derivationContext: context(),
        },
        new AbortController().signal,
      );
      expect(attempt.kind).toBe(code === null ? "prepared" : "refused");
      if (attempt.kind === "refused")
        expect(attempt.diagnostics[0]).toMatchObject({ code, fault: "user" });
    }
  });

  it("keys resolution queries read from import nodes by their exact target", async () => {
    const main = [
      '/// <reference path="globals.ts" />',
      'import { value } from "./value.ts";',
      'import type { Shape } from "./shape";',
      'import { relay } from "./barrel";',
      'import "./setup";',
      'export type Wrapped = import("./shape").Shape;',
      "export const read = (shape: Shape): number => value + relay + shape.size;",
      "",
    ].join("\n");
    const files = [
      { path: "app/main.ts", source: main },
      { path: "app/value.ts", source: "export const value = 1;\n" },
      { path: "app/shape.ts", source: "export interface Shape { readonly size: number }\n" },
      { path: "app/barrel.ts", source: 'export { relay } from "./relay";\n' },
      { path: "app/relay.ts", source: "export const relay = 2;\n" },
      { path: "app/setup.ts", source: "export const ready = true;\n" },
      { path: "app/globals.ts", source: "export type Global = string;\n" },
    ];
    const norm = await normalizeProjectModules(files, { catalogRecords: NO_CATALOG_RECORDS_V1 });
    const normalized = norm.files.find((file) => file.path === "app/main.ts")!;
    const fromNodes = resolutionOwnerInputsV1("app/main.ts", {
      path: "app/main.ts",
      module: { nf: normalized.nf },
      imports: normalized.imports,
    } as never);
    // A project specifier is keyed by the exact path it resolves to, not as authored, so no key
    // depends on which `.ts`/`.tsx` twins exist.
    expect(new Set(fromNodes.map((row) => row.specifier))).toEqual(
      new Set(["./globals.ts", "./value.ts", "./shape.ts", "./barrel.ts", "./setup.ts"]),
    );
    expect(fromNodes).toContainEqual({
      sourcePath: "app/main.ts",
      specifier: "./setup.ts",
      imported: null,
      local: null,
    });
    expect(fromNodes).toContainEqual({
      sourcePath: "app/main.ts",
      specifier: "./barrel.ts",
      imported: "relay",
      local: "relay",
    });
  });

  it("indexes nested import types and triple-slash project paths as type-only dependencies", async () => {
    const norm = await normalizeProjectModules(
      [
        {
          path: "app/main.ts",
          source:
            '/// <reference path="types.ts" />\n' +
            '/// <reference lib="dom" />\n' +
            'export type Wrapped = Readonly<import("./types").Value>;\n',
        },
        { path: "app/types.ts", source: "export type Value = string;\n" },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const main = norm.files.find((file) => file.path === "app/main.ts")!;
    // The path reference and the import type name one module, keyed by its exact path.
    expect(
      resolutionOwnerInputsV1("app/main.ts", {
        path: main.path,
        module: { nf: main.nf },
        imports: main.imports,
      } as never),
    ).toEqual([
      {
        sourcePath: "app/main.ts",
        specifier: "./types.ts",
        imported: null,
        local: null,
      },
    ]);
  });

  it("counts every repeated parse visit reached before TS or CSS failure", async () => {
    const cases: readonly {
      readonly files: readonly [string, string][];
      readonly expected: number;
    }[] = [
      {
        files: [
          ["a.css", ".a { color: red; }"],
          ["b.ts", "export namespace Value {}"],
        ],
        expected: 2,
      },
      {
        files: [
          ["a.ts", "export namespace Value {}"],
          ["z.css", ".z { color: red; }"],
        ],
        expected: 1,
      },
      {
        files: [
          ["a.css", ".a {"],
          ["b.ts", "export const value = 1;"],
        ],
        expected: 1,
      },
      {
        files: [
          ["a.ts", "export const value = 1;"],
          ["z.css", ".z {"],
        ],
        expected: 2,
      },
    ];
    const actual: { readonly kind: string; readonly parsed: number }[] = [];
    for (const { files } of cases) {
      const attempt = await createColdProjectRevisionPreparer(provider(null)).prepare(
        {
          kind: "project-opening",
          source: source(...files),
          assets: Object.freeze({ revision: 1, assets: Object.freeze([]) }),
          derivationContext: context(),
        },
        new AbortController().signal,
      );
      actual.push({ kind: attempt.kind, parsed: attempt.work.parsedSourceUnits });
    }
    expect(actual).toEqual(cases.map(({ expected }) => ({ kind: "refused", parsed: expected })));
  });

  it("preserves completed source projection when cold asset admission fails", async () => {
    PARSED_PATHS.length = 0;
    const failure = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(["app/main.ts", "export function value(): number { return 1; }"]),
        assets: { revision: 1, assets: [{ path: "public/broken.png", bytes: new Uint8Array() }] },
        derivationContext: context(),
      },
      new AbortController().signal,
    ).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({
      work: {
        parsedSourceUnits: 0,
        contentProjection: {
          sourceUnitsEnumerated: 1,
          sourceUnitsHashed: 1,
          sourceTreeNodesWritten: 3,
          assetUnitsEnumerated: 1,
          assetUnitsHashed: 0,
        },
      },
    });
    expect(PARSED_PATHS).toEqual([]);
  });

  it("preserves completed opening work when final accepted-head observation fails", async () => {
    let reads = 0;
    const preparer = createColdProjectRevisionPreparer({
      readCatalogRecords: () => new Map(),
      accepted() {
        if (reads++ > 0) throw new Error("accepted-head observation failed");
        return null;
      },
      async loadAccepted() {
        return { kind: "missing" };
      },
    });
    resetContentIndexTrace();
    resetSourceViewTrace();
    SOURCE_VIEW_TRACE.enabled = true;
    let attempt: Awaited<ReturnType<typeof preparer.prepare>>;
    try {
      attempt = await withResolutionInputTrace(() =>
        preparer.prepare(
          {
            kind: "project-opening",
            source: source(["app/main.ts", "export function value(): number { return 1; }"]),
            assets: assets(),
            derivationContext: context(),
          },
          new AbortController().signal,
        ),
      );
    } finally {
      SOURCE_VIEW_TRACE.enabled = false;
    }
    expectActualSourceViewWork(attempt);
    expect(attempt.work.contentProjection.sourceViewRowsRead).toBeGreaterThan(2);
    expect(attempt.kind).toBe("refused");
    expect(attempt.work.parsedSourceUnits).toBe(PARSED_PATHS.length);
    expect(attempt.work.parsedSourceUnits).toBeGreaterThan(0);
    expect(attempt.work.contentProjection.sourceUnitsHashed).toBe(1);
    expectActualResolutionWork(attempt);
  });

  it("owns opening input bytes before asynchronous derivation", async () => {
    const inputSource = source(["app/main.ts", "export const value = 1;"]);
    const original = Uint8Array.from(inputSource.files[0]!.bytes);
    const pending = createColdProjectRevisionPreparer(provider(null)).prepare(
      {
        kind: "project-opening",
        source: inputSource,
        assets: Object.freeze({ revision: 1, assets: Object.freeze([]) }),
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    inputSource.files[0]!.bytes.fill(0);
    const attempt = await pending;
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    expect(attempt.prepared.facts.source.source.files[0]!.bytes).toEqual(original);
  });

  it("returns stale and publishes no opening when the accepted head races derivation", async () => {
    const late = await material("1", 0);
    let reads = 0;
    const p: ColdFactProvider = {
      readCatalogRecords: () => new Map(),
      accepted: () => (++reads === 1 ? null : late.accepted),
      async loadAccepted() {
        return { kind: "missing" };
      },
    };
    const attempt = await createColdProjectRevisionPreparer(p).prepare(
      {
        kind: "project-opening",
        source: source(["app/main.ts", "export const value = 1;"]),
        assets: Object.freeze({ revision: 1, assets: Object.freeze([]) }),
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("stale");
    expect(attempt.work.parsedSourceUnits).toBe(1);
  });

  it("requires cold recovery before a protocol successor", async () => {
    const accepted = await material("1", 0);
    const hash = await sourceContentHash(accepted.source.files[0]!.bytes);
    const request = {
      kind: "project-source",
      change: {
        kind: "source-change",
        version: 1,
        basis: {
          revision: 3,
          accepted: {
            acceptedRevisionId: accepted.accepted.acceptedRevisionId,
            acceptedRecordId: accepted.accepted.acceptedRecordId,
          },
          head: accepted.accepted.head,
          derivationContextId: context().id,
        },
        changes: [
          {
            operation: "replace-source-unit",
            path: "app/main.ts",
            expectedContentHash: hash,
            source: E.encode("export function value(): number { return 2; }"),
          },
        ],
      },
      derivationContext: context(),
    } as unknown as PreparationRequest;
    const attempt = await createColdProjectRevisionPreparer(provider(accepted)).prepare(
      request,
      new AbortController().signal,
    );
    expect(attempt).toMatchObject({
      kind: "cold-required",
      reason: "accepted-facts-missing",
    });
  });

  it("recovers accepted facts then emits exact source delta and retains unchanged binary assets", async () => {
    const accepted = await material("1", 0);
    const p = provider(accepted);
    const preparer = createColdProjectRevisionPreparer(p);
    expect(
      (
        await preparer.recover(
          recoveryBasis(accepted),
          "accepted-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");
    const hash = await sourceContentHash(accepted.source.files[0]!.bytes);
    const request = {
      kind: "project-source",
      change: {
        kind: "source-change",
        version: 1,
        basis: {
          revision: 3,
          accepted: {
            acceptedRevisionId: accepted.accepted.acceptedRevisionId,
            acceptedRecordId: accepted.accepted.acceptedRecordId,
          },
          head: accepted.accepted.head,
          derivationContextId: context().id,
        },
        changes: [
          {
            operation: "replace-source-unit",
            path: "app/main.ts",
            expectedContentHash: hash,
            source: E.encode("export function value(): number { return 2; }"),
          },
        ],
      },
      derivationContext: context(),
    } as unknown as PreparationRequest;
    const attempt = await preparer.prepare(request, new AbortController().signal);
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared" || attempt.prepared.occurrenceRequest.kind !== "successor")
      return;
    expect(attempt.prepared.occurrenceRequest.sourceDelta.mutations).toHaveLength(1);
    expect(attempt.prepared.occurrenceRequest.assetDelta.mutations).toEqual([]);
    expect(attempt.prepared.facts.assets.saved[0]!.contentId).toBe(
      savedProjectAssetV1("public/pixel.png", png).contentId,
    );
    expect(attempt.prepared.occurrenceRequest.requestId).toMatch(/^paor2_b3:/u);
    expect(attempt.work).toMatchObject({
      mode: "warm",
      changedSourceUnits: 1,
      changedAssetUnits: 0,
      parsedSourceUnits: 1,
      normalizedLeavesRead: 2,
      normalizedLeavesWritten: 2,
      normalizedTreeNodesRead: 3,
      normalizedTreeNodesWritten: 3,
      declarationSummaryUnits: 1,
      legacyDerivedUnitsProjected: 1,
      contentProjection: {
        sourceUnitsEnumerated: 1,
        assetUnitsEnumerated: 0,
        sourceUnitsHashed: 3,
        assetUnitsHashed: 0,
        assetUnitsCanonicalized: 0,
        assetSavedUnitsCopied: 0,
        assetTreeNodesRead: 0,
        assetTreeNodesWritten: 0,
      },
    });
    expect(attempt.work.contentProjection.sourceTreeNodesRead).toBe(21);
    expect(attempt.work.contentProjection.sourceTreeNodesWritten).toBe(6);
  });

  it("prepares an isolated replacement beside unchanged modules and assets", async () => {
    const original = source(
      ["app/main.ts", "export function value(): number { return 1; }"],
      ["app/stable.ts", "export function stable(): number { return 7; }"],
    );
    const accepted = await materialFromSource(original, 0);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    const recovery = await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(recovery.kind).toBe("recovered");
    if (recovery.kind !== "recovered") return;
    const nextText = "export function value(): number { return 2; }";
    const request = await replaceSourceRequest(accepted, nextText);
    PARSED_PATHS.length = 0;
    const attempt = await preparer.prepare(request, new AbortController().signal);
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    expect(PARSED_PATHS).not.toContain("app/stable.ts");
    expect(attempt.work.parsedSourceUnits).toBe(PARSED_PATHS.length);
    expect(attempt.work.contentProjection).toMatchObject({
      sourceUnitsEnumerated: 1,
      assetUnitsEnumerated: 0,
      assetUnitsHashed: 0,
    });
    const prior = recovery.recovered[0]!.facts;
    expect(attempt.prepared.facts.semanticUnits.find((unit) => unit.path === "app/stable.ts")).toBe(
      prior.semanticUnits.find((unit) => unit.path === "app/stable.ts"),
    );
    expect(attempt.prepared.facts.derived.files[1]).toBe(prior.derived.files[1]);
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          ["app/main.ts", nextText],
          ["app/stable.ts", "export function stable(): number { return 7; }"],
        ),
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: ["app/main.ts"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expect(attempt.prepared.facts.projectFactSnapshotId).toBe(oracle.facts.projectFactSnapshotId);
    expect(attempt.prepared.facts.normalized).toEqual(oracle.facts.normalized);
    expect(nativeFactRowsV1(attempt.prepared.facts.derived)).toEqual(
      nativeFactRowsV1(oracle.facts.derived),
    );
    expect(attempt.prepared.facts.impact).toEqual(oracle.facts.impact);
    expectSemanticInventoryOracle(attempt, oracle);
    expect(attempt.work.queryUseSiteRowsHashed).toBe(0);
    expect(attempt.work.routerActionUseSiteRowsHashed).toBe(0);
    expect(attempt.work.wholeProjectAffected).toBe(false);
    expect(attempt.work.correspondenceCanonicalRowsEncoded).toBe(0);
    expect(attempt.work.semanticInventories).toMatchObject({
      inventoryOwnerLookups: 7,
      inventoryRowsHashed: 10,
      inventoryPathHashes: 14,
    });
  });

  // An explicit package import binds its name, so a project export of that name changes nothing it reads.
  it("prepares a new export named like another module's package import without cold derivation", async () => {
    const stable =
      'import { createSignal } from "solid-js";\nexport function stable(): number { return createSignal(7)[0](); }';
    const original = source(
      ["app/main.ts", "export function value(): number { return 1; }"],
      ["app/stable.ts", stable],
    );
    const accepted = await materialFromSource(original, 0);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    const recovery = await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(recovery.kind).toBe("recovered");
    const nextText =
      "export function value(): number { return 1; }\nexport function createSignal(): number { return 2; }";
    const attempt = await preparer.prepare(
      await replaceSourceRequest(accepted, nextText),
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    expect(attempt.work.resolution.resolutionFallbacks).toBe(0);
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(["app/main.ts", nextText], ["app/stable.ts", stable]),
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: ["app/main.ts"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expect(attempt.prepared.facts.projectFactSnapshotId).toBe(oracle.facts.projectFactSnapshotId);
  });

  // Auto-repair writes a supplied import into the accepted bytes, so a project export of that name
  // changes nothing the file reads, with auto-repair on as with it off.
  it("prepares a new export named like an auto-repair-supplied package import", async () => {
    const main = "export function value(): number { return 1; }";
    const stable =
      'import { onCleanup } from "solid-js";\nexport function stable(): void { onCleanup(() => {}); }';
    const initial = await materialFromSource(
      source(
        ["app/main.ts", main],
        ["app/items.ts", "export function clear(): void {}"],
        ["app/stable.ts", stable],
      ),
      0,
    );
    const advancing = advancingProvider(initial);
    const preparer = createColdProjectRevisionPreparer(advancing, { autoRepair: true });
    expect(
      (
        await preparer.recover(
          recoveryBasis(initial),
          "accepted-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");
    // Auto-repair supplies `onCleanup` from solid-js to items.ts.
    const supplied = await preparer.prepare(
      await replaceSourcePathRequest(
        initial,
        "app/items.ts",
        "export function clear(): void { onCleanup(() => {}); }",
      ),
      new AbortController().signal,
    );
    expect(supplied.kind).toBe("prepared");
    if (supplied.kind !== "prepared") return;
    expect(supplied.prepared.rewrittenPaths).toEqual(["app/items.ts"]);
    const accepted = acceptPreparedSuccessor(supplied);
    advancing.advance(accepted);
    preparer.retainAccepted(supplied.prepared, accepted.accepted);
    const items = new TextDecoder().decode(
      accepted.source.files.find((file) => file.path === "app/items.ts")!.bytes,
    );
    expect(items).toContain('import { onCleanup } from "solid-js";');

    const nextMain = `${main}\nexport function onCleanup(): number { return 2; }`;
    PARSED_PATHS.length = 0;
    const attempt = await preparer.prepare(
      await replaceSourcePathRequest(accepted, "app/main.ts", nextMain),
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    expect(attempt.work.resolution.resolutionFallbacks).toBe(0);
    // The hand-written import of the same name is not derived again.
    expect(PARSED_PATHS).not.toContain("app/stable.ts");
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          ["app/main.ts", nextMain],
          ["app/items.ts", items],
          ["app/stable.ts", stable],
        ),
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: ["app/main.ts"],
        changedAssetPaths: [],
        autoRepair: true,
      },
      new AbortController().signal,
    );
    expect(attempt.prepared.facts.projectFactSnapshotId).toBe(oracle.facts.projectFactSnapshotId);
  });

  // #1243: globals never rebind. A free read of a global is never offered to a project export, so
  // a new export of that name changes no other file, and warm preparation agrees with cold. The
  // globals are every table's: a browser global in client code, and `process` (outside
  // `isKnownGlobal`) in a `"use esm"` module, which the permissive server tier admits.
  const browserReader = 'export function ask(): boolean { return confirm("ok"); }';
  const browserExporter = "export function confirm(_message: string): boolean { return true; }";
  const esmReader =
    '"use esm";\nexport function ask(): string | undefined { return process.env.X; }';
  const esmExporter = "export function process(): number { return 2; }";
  describe.each([
    ["confirm, auto-repair off", false, browserReader, browserExporter],
    ["confirm, auto-repair on", true, browserReader, browserExporter],
    ['"use esm" process.env, auto-repair off', false, esmReader, esmExporter],
    ['"use esm" process.env, auto-repair on', true, esmReader, esmExporter],
  ])(
    "a new project export named like a freely read global (%s)",
    (_label, autoRepair, reader, exporter) => {
      const main = "export function value(): number { return 1; }";

      async function preparedLikeCold(
        edit: (accepted: ColdAcceptedMaterial) => Promise<PreparationRequest>,
        next: ColdAcceptedMaterial["source"],
        changedSourcePaths: readonly string[],
      ): Promise<void> {
        const accepted = await materialFromSource(
          source(["app/a.ts", main], ["app/b.ts", reader]),
          0,
          undefined,
          undefined,
          autoRepair,
        );
        const preparer = createColdProjectRevisionPreparer(provider(accepted), { autoRepair });
        const recovery = await preparer.recover(
          recoveryBasis(accepted),
          "accepted-facts-missing",
          new AbortController().signal,
        );
        expect(recovery.kind).toBe("recovered");
        const attempt = await preparer.prepare(await edit(accepted), new AbortController().signal);
        expect(attempt.kind).toBe("prepared");
        if (attempt.kind !== "prepared") return;
        const warmReader = attempt.prepared.facts.derived.files.find(
          (file) => file.path === "app/b.ts",
        );
        expect(warmReader?.imports).toEqual([]);

        const oracle = await deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: next,
            assets: accepted.assets,
            derivationContext: context(),
            changedSourcePaths,
            changedAssetPaths: [],
            autoRepair,
          },
          new AbortController().signal,
        );
        expect(oracle.facts.diagnostics).toEqual([]);
        expect(oracle.facts.derived.rewrites).toEqual([]);
        expect(attempt.prepared.facts.projectFactSnapshotId).toBe(
          oracle.facts.projectFactSnapshotId,
        );

        // The accepted revision recovers cold with a fresh preparer.
        const successor = acceptPreparedSuccessor(attempt);
        const fresh = createColdProjectRevisionPreparer(
          provider(successor, [accepted, successor]),
          {
            autoRepair,
          },
        );
        const recovered = await fresh.recover(
          recoveryBasis(successor),
          "accepted-facts-missing",
          new AbortController().signal,
        );
        expect(recovered.kind).toBe("recovered");
        if (recovered.kind !== "recovered") return;
        expect(
          recovered.recovered.at(-1)!.facts.normalized.revision.normalizedProjectRevisionId,
        ).toBe(successor.accepted.normalizedProjectRevisionId);
      }

      it("leaves the reader on the global when an edit adds the export", async () => {
        const nextMain = `${main}\n${exporter}`;
        await preparedLikeCold(
          (accepted) => replaceSourcePathRequest(accepted, "app/a.ts", nextMain),
          source(["app/a.ts", nextMain], ["app/b.ts", reader]),
          ["app/a.ts"],
        );
      });

      it("leaves the reader on the global when a new module adds the export", async () => {
        await preparedLikeCold(
          async (accepted) => {
            const template = await replaceSourcePathRequest(accepted, "app/a.ts", main);
            if (template.kind !== "project-source") throw new TypeError("expected project source");
            return {
              ...template,
              change: {
                ...template.change,
                changes: [
                  {
                    operation: "create-source-unit",
                    path: "app/dialog.ts",
                    source: E.encode(exporter),
                  },
                ],
              },
            } as unknown as PreparationRequest;
          },
          source(["app/a.ts", main], ["app/b.ts", reader], ["app/dialog.ts", exporter]),
          ["app/dialog.ts"],
        );
      });
    },
  );

  // #1243: a free read no global table admits refuses when no module provides it, so no accepted
  // module holds such a read and a later export of that name has nothing to rebind. The check is
  // module-wide: a component body, the module top level of every executor (`typeof` and `if`
  // included), an ambient-authority root (`require`) or a former lowering root (`t`) in client
  // code, and any name a server body reads that the server tier does not hold, browser globals
  // included (`status`). The DOM lib declares `status`, so the type checker accepts every one.
  const unbound = (name: string) => `KST_UNRESOLVED_IDENTIFIER: unresolved identifier ${name}`;
  describe.each([
    [
      "client require",
      "export function ask(): unknown { return typeof require; }",
      unbound("require"),
    ],
    ["client t", "export function ask(): unknown { return t; }", unbound("t")],
    [
      "client handler t",
      "export function Ask(props: {}) { return <button onClick={() => t}>x</button>; }",
      "KST_UNRESOLVED_IDENTIFIER",
    ],
    [
      '"use server" status',
      '"use server";\nexport async function ask(): Promise<unknown> { return status; }',
      `${unbound("status")} in server function ask`,
    ],
    [
      'inline "use server" foo in a "use esm" module',
      '"use esm";\nexport async function ask(): Promise<unknown> { "use server"; return foo; }',
      `${unbound("foo")} in server function`,
    ],
    [
      "component body status",
      'export function App() { const text = status === "done" ? "Done" : "Open"; return <p>{text}</p>; }',
      unbound("status"),
    ],
    ["module top-level status", "export const label = String(status);", unbound("status")],
    ["module top-level typeof status", "export const kind = typeof status;", unbound("status")],
    [
      "module top-level if (status)",
      "if (status) console.log(1);\nexport const kind = 1;",
      unbound("status"),
    ],
    [
      '"use esm" module top-level status',
      '"use esm";\nexport const label = String(status);',
      unbound("status"),
    ],
    [
      '"use interpreter" module top-level status',
      '"use interpreter";\nexport const label = String(status);',
      unbound("status"),
    ],
    [
      '"use server" module top-level typeof status',
      '"use server";\nconst kind = typeof status;\nexport async function ask(): Promise<string> { return kind; }',
      unbound("status"),
    ],
    [
      '"use server" arrow export document',
      '"use server";\nexport const load = async (): Promise<string> => document.title;',
      `${unbound("document")} in server function load`,
    ],
  ])("a free read outside every global table (%s)", (_label, reader, expected) => {
    const path = reader.includes("<") ? "app/b.tsx" : "app/b.ts";
    it.each([false, true])("refuses alone (auto-repair %s)", async (autoRepair) => {
      await expect(
        deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: source(
              ["app/a.ts", "export function value(): number { return 1; }"],
              [path, reader],
            ),
            assets: assets(),
            derivationContext: context(),
            autoRepair,
          },
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ message: expect.stringContaining(expected) });
    });
  });

  // An HTTP route handler is server code: it reads the server table, so a browser global it reads
  // refuses as a `"use server"` body's does.
  it.each([
    [false, "export async function GET(): Promise<string> { return document.title; }"],
    [true, "export async function GET(): Promise<string> { return document.title; }"],
    [false, "export const GET = async (): Promise<string> => document.title;"],
    [true, "export const GET = async function (): Promise<string> { return document.title; };"],
  ])(
    "refuses a browser global in a route handler body (auto-repair %s): %s",
    (autoRepair, handler) =>
      withRouting({ directory: "app/routes", pages: "explicit" }, async () => {
        await expect(
          deriveColdProjectFacts(
            {
              recordStore: { readCatalogRecords: () => new Map() },
              source: source(["app/routes/api/title.ts", handler]),
              assets: assets(),
              derivationContext: context(),
              autoRepair,
            },
            new AbortController().signal,
          ),
        ).rejects.toMatchObject({
          message: expect.stringContaining(`${unbound("document")} in server function GET`),
        });
      }),
  );

  describe("draft derived files", () => {
    const draftFixture = async (options?: { readonly autoReprint: boolean }) => {
      const accepted = await materialFromSource(
        source(
          ["app/format.ts", "export function heading(): number { return 1; }"],
          [
            "app/page.ts",
            'import { heading } from "./format";\nexport function page(): number { return heading(); }',
          ],
          ["app/stable.ts", "export function stable(): number { return 7; }"],
        ),
        0,
      );
      // A provider failure stands for any throw inside `prepare`, whose catch answers `refused`.
      const port = provider(accepted);
      let acceptedReadFailure: Error | undefined;
      const preparer = createColdProjectRevisionPreparer(
        {
          ...port,
          accepted: () => {
            if (acceptedReadFailure !== undefined) throw acceptedReadFailure;
            return port.accepted();
          },
        },
        options,
      );
      const recovery = await preparer.recover(
        recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      expect(recovery.kind).toBe("recovered");
      const faults: ColdFactDiagnostic[] = [];
      const reportFaults = (rows: readonly ColdFactDiagnostic[]) => void faults.push(...rows);
      const draftRequest = async (next: string) =>
        (await replaceSourcePathRequest(accepted, "app/format.ts", next)) as Parameters<
          typeof preparer.draftDerivedFiles
        >[0];
      const read = async (next: string) =>
        preparer.draftDerivedFiles(
          await draftRequest(next),
          new AbortController().signal,
          reportFaults,
        );
      const failAcceptedRead = (failure: Error | undefined) => {
        acceptedReadFailure = failure;
      };
      return { accepted, preparer, read, draftRequest, faults, reportFaults, failAcceptedRead };
    };
    const normalizeWhole = (accepted: ColdAcceptedMaterial, next: string) =>
      normalizeProjectSourcesForDerive(
        accepted.source.files.map((file) => ({
          path: file.path,
          source: file.path === "app/format.ts" ? next : new TextDecoder().decode(file.bytes),
        })),
        {
          catalogRecords: NO_CATALOG_RECORDS_V1,
          authorImportableMembership: acceptedSourceAuthorImportableMembership(),
          nodeBuiltinImports: "admitted",
        },
      );

    it("matches normalizing the whole draft, spans and authorities included", async () => {
      const { accepted, read } = await draftFixture();
      const next = "\n\nexport function heading(): number { /* kept */ return 2; }";
      const files = await read(next);
      expect(files).not.toBeNull();
      const whole = await normalizeWhole(accepted, next);
      const viaPreparer = files!.map(normalizedSourceFileForDerivedV1);
      expect(viaPreparer.map((file) => file.path)).toEqual(whole.files.map((file) => file.path));
      for (const [index, file] of whole.files.entries()) {
        const other = viaPreparer[index]!;
        expect(other).toEqual(file);
        expect(issuedSpansOfV1(other)).toEqual(issuedSpansOfV1(file));
        expect(authenticatedSourceCommentsOf(other)).toEqual(authenticatedSourceCommentsOf(file));
        expect(authenticatedAuthoredSourceTextOf(other)).toEqual(
          authenticatedAuthoredSourceTextOf(file),
        );
      }
    });

    it("retains nothing across reads, and a later edit still prepares", async () => {
      const { accepted, preparer, read } = await draftFixture();
      const before = decodedAnalysisCacheStatusV1(preparer);
      for (let index = 0; index < 5; index += 1)
        expect(
          await read(`export function heading(): number { return ${index + 2}; }`),
        ).not.toBeNull();
      expect(decodedAnalysisCacheStatusV1(preparer)).toMatchObject({
        retainedBytes: before.retainedBytes,
        pinnedEntries: before.pinnedEntries,
      });
      const attempt = await preparer.prepare(
        await replaceSourcePathRequest(
          accepted,
          "app/format.ts",
          "export function heading(): number { return 9; }",
        ),
        new AbortController().signal,
      );
      expect(attempt.kind).toBe("prepared");
    });

    it("reports a preparation system fault and leaves the read to whole normalization", async () => {
      const { accepted, read, faults, failAcceptedRead } = await draftFixture();
      const next = "export function heading(): number { return 2; }";
      failAcceptedRead(new Error("accepted read failed"));
      expect(await read(next)).toBeNull();
      expect(faults).toEqual([
        expect.objectContaining({
          code: "KST_INTERNAL_FAULT",
          fault: "system",
          message: expect.stringContaining("accepted read failed"),
        }),
      ]);
      // The caller's whole normalization answers this draft, as the preparer does once it works.
      const whole = await normalizeWhole(accepted, next);
      failAcceptedRead(undefined);
      const files = await read(next);
      expect(files!.map(normalizedSourceFileForDerivedV1)).toEqual(whole.files);
      expect(faults).toHaveLength(1);
    });

    it("reports nothing for an outcome the draft or its basis explains", async () => {
      const { accepted, preparer, read, draftRequest, faults, reportFaults } = await draftFixture();
      const valid = "export function heading(): number { return 2; }";
      const signal = new AbortController().signal;
      // Refused for its own syntax; prepared with a broken import the owner would refuse.
      expect(await read("export function heading(: number {")).toBeNull();
      expect(await read("export function other(): number { return 1; }")).toBeNull();
      // Cancelled.
      expect(
        await preparer.draftDerivedFiles(
          await draftRequest(valid),
          AbortSignal.abort(),
          reportFaults,
        ),
      ).toBeNull();
      // Cold-required: this preparer retains no accepted facts yet.
      expect(
        await createColdProjectRevisionPreparer(provider(accepted)).draftDerivedFiles(
          await draftRequest(valid),
          signal,
          reportFaults,
        ),
      ).toBeNull();
      expect(faults).toEqual([]);
    });

    it("yields null when preparation would print other bytes than the draft", async () => {
      const { read } = await draftFixture({ autoReprint: true });
      expect(await read("export function heading(): number { return 2; }")).toBeNull();
    });

    it("yields null for a broken import or re-export that owner preparation would refuse", async () => {
      const broken = await draftFixture();
      expect(await broken.read("export function other(): number { return 1; }")).toBeNull();
      const accepted = await materialFromSource(
        source(
          ["app/format.ts", "export function heading(): number { return 1; }"],
          ["app/barrel.ts", 'export { heading } from "./format";'],
        ),
        0,
      );
      const preparer = createColdProjectRevisionPreparer(provider(accepted));
      await preparer.recover(
        recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      expect(
        await preparer.draftDerivedFiles(
          (await replaceSourcePathRequest(
            accepted,
            "app/format.ts",
            "export function other(): number { return 1; }",
          )) as Parameters<typeof preparer.draftDerivedFiles>[0],
          new AbortController().signal,
          failOnDraftFault,
        ),
      ).toBeNull();
    });

    // A resolution query counts a type or a re-export local as present; whole normalization does not.
    it.each<[string, [string, string][], [string, string][]]>([
      [
        "a value import of what became a type",
        [
          ["app/a.ts", "export function T(): number { return 1; }"],
          ["app/b.ts", 'import { T } from "./a";\nexport const value = T;'],
        ],
        [["app/a.ts", "export type T = number;"]],
      ],
      [
        "a value import added with its type in one draft",
        [
          ["app/a.ts", "export function other(): number { return 1; }"],
          ["app/b.ts", "export const value = 1;"],
        ],
        [
          ["app/a.ts", "export type T = number;\nexport function other(): number { return 1; }"],
          ["app/b.ts", 'import { T } from "./a";\nexport const value = T;'],
        ],
      ],
      [
        "a re-export cycle",
        [
          ["app/a.ts", "export const x = 1;"],
          ["app/b.ts", 'export { x } from "./a";'],
        ],
        [["app/a.ts", 'export { x } from "./b";']],
      ],
      [
        "an import through a re-export cycle",
        [
          ["app/a.ts", "export const x = 1;"],
          ["app/b.ts", 'export { x } from "./a";'],
          ["app/c.ts", 'import { x } from "./b";\nexport const y = x;'],
        ],
        [["app/a.ts", 'export { x } from "./b";']],
      ],
    ])("yields null for %s", async (_name, files, changes) => {
      const accepted = await materialFromSource(source(...files), 0);
      const preparer = createColdProjectRevisionPreparer(provider(accepted));
      await preparer.recover(
        recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      expect(
        await preparer.draftDerivedFiles(
          (await replaceSourcePathsRequest(accepted, changes)) as Parameters<
            typeof preparer.draftDerivedFiles
          >[0],
          new AbortController().signal,
          failOnDraftFault,
        ),
      ).toBeNull();
    });

    it("yields null for an import type that names no module", async () => {
      const { read } = await draftFixture();
      expect(
        await read(
          'export type U = import("./gone").T;\nexport function heading(): number { return 2; }',
        ),
      ).toBeNull();
    });

    it("yields null when preparation does not prepare the draft", async () => {
      const { read } = await draftFixture();
      expect(await read("export function heading(: number {")).toBeNull();
    });
  });

  describe("retention of forgotten facts", () => {
    const moduleText = (value: number) => `export const value = ${value};`;
    const files: [string, string][] = [
      ["app/a.ts", moduleText(0)],
      ["app/b.ts", moduleText(0)],
      ["app/c.ts", moduleText(0)],
    ];
    const open = async () => {
      const initial = await materialFromSource(source(...files), 0);
      const advancing = advancingProvider(initial);
      const preparer = createColdProjectRevisionPreparer(advancing);
      await preparer.recover(
        recoveryBasis(initial),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      let head = initial;
      const prepare = async (path: string, next: string) => {
        const attempt = await preparer.prepare(
          await replaceSourcePathRequest(head, path, next),
          new AbortController().signal,
        );
        if (attempt.kind !== "prepared") throw new TypeError(`edit was ${attempt.kind}`);
        return attempt;
      };
      return {
        preparer,
        assets: initial.assets,
        request: (path: string, next: string) => replaceSourcePathRequest(head, path, next),
        prepare,
        commit: async (path: string, next: string) => {
          const attempt = await prepare(path, next);
          const accepted = acceptPreparedSuccessor(attempt);
          advancing.advance(accepted);
          preparer.retainAccepted(attempt.prepared, accepted.accepted);
          head = accepted;
          return new WeakRef(attempt.prepared.facts);
        },
      };
    };
    const collect = async () => {
      setFlagsFromString("--expose-gc");
      const gc = runInNewContext("gc") as () => void;
      for (let turn = 0; turn < 4; turn += 1) {
        await new Promise((resolve) => setImmediate(resolve));
        gc();
      }
    };

    // Later heads share the unchanged units of earlier ones; no shared unit keeps its head alive.
    it("frees a head past the retained bound when edits move across modules", async () => {
      const t = await open();
      const heads: WeakRef<ColdFactSnapshot>[] = [];
      for (let edit = 1; edit <= 15; edit += 1) {
        heads.push(await t.commit(files[edit % files.length]![0], moduleText(edit)));
      }
      await collect();
      expect(heads.slice(0, 3).map((head) => head.deref() === undefined)).toEqual([
        true,
        true,
        true,
      ]);
      expect(heads.at(-1)!.deref()).toBeDefined();
    });

    it("frees a released candidate's facts and its changed unit", async () => {
      const t = await open();
      const released = await (async () => {
        const { prepared } = await t.prepare("app/a.ts", moduleText(1));
        t.preparer.releasePrepared(prepared);
        const unit = prepared.facts.semanticUnits.find((row) => row.path === "app/a.ts")!;
        return [new WeakRef(prepared.facts), new WeakRef(unit)];
      })();
      await collect();
      expect(released.map((ref) => ref.deref())).toEqual([undefined, undefined]);
    });
  });

  // The isolated attempt is a bounded derivation: its invariant failure is no verdict on the edit.
  // The successor declines such a failure to cold derivation (`cold-required`), which admits it.
  it("declines an isolated attempt's invariant failure to cold derivation", async () => {
    const original = source(
      ["app/main.ts", "export function value(): number { return 1; }"],
      ["app/stable.ts", "export function stable(): number { return 7; }"],
    );
    const accepted = await materialFromSource(original, 0);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    const recovery = await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(recovery.kind).toBe("recovered");
    const nextText = "export function value(): number { return 2; }";
    BOUNDED_FAULT.path = "app/main.ts";
    BOUNDED_FAULT.thrown = 0;
    let attempt: Awaited<ReturnType<typeof preparer.prepare>>;
    try {
      attempt = await preparer.prepare(
        await replaceSourceRequest(accepted, nextText),
        new AbortController().signal,
      );
    } finally {
      BOUNDED_FAULT.path = null;
    }
    // The isolated attempt and the successor's first parse each fail once.
    expect(BOUNDED_FAULT.thrown).toBe(2);
    expect(attempt.kind).toBe("cold-required");
    expect(attempt.work.resolution.resolutionFallbacks).toBe(1);
    const cold = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          ["app/main.ts", nextText],
          ["app/stable.ts", "export function stable(): number { return 7; }"],
        ),
        assets: accepted.assets,
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    expect(cold.facts.diagnostics).toEqual([]);
  });

  // The global route keeps a predecessor unit only when it equals the fresh one. An importer's reuse
  // key holds the public contract id of the module it names; behind a re-export that id does not
  // change when the source module gains "use server", but the importer's query does.
  it("keeps no predecessor unit whose NF a classification change behind a barrel changed", async () => {
    const api = (directive: string) =>
      `${directive}export async function getTodos(): Promise<string[]> { return []; }\n`;
    const files = (apiText: string) =>
      source(
        ["app/api.ts", apiText],
        [
          "app/main.ts",
          'import { query } from "@solidjs/router";\nimport { getTodos } from "./barrel";\nexport const todos = query(getTodos, "todos");\n',
        ],
        ["app/barrel.ts", 'export { getTodos } from "./api";\n'],
      );
    const accepted = await materialFromSource(files(api("")), 0);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    // The successor declines, and the edit reaches every module: the global route derives it.
    BOUNDED_FAULT.path = "app/api.ts";
    let attempt: Awaited<ReturnType<typeof preparer.prepare>>;
    try {
      attempt = await preparer.prepare(
        await replaceSourcePathRequest(accepted, "app/api.ts", api('"use server";\n')),
        new AbortController().signal,
      );
    } finally {
      BOUNDED_FAULT.path = null;
    }
    if (attempt.kind !== "prepared") throw new TypeError(`edit was ${attempt.kind}`);
    expect(attempt.work.resolution.resolutionFallbacks).toBe(1);
    expect(attempt.work.wholeProjectAffected).toBe(true);
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: files(api('"use server";\n')),
        assets: accepted.assets,
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    const leaves = (facts: ColdFactSnapshot) =>
      facts.semanticUnits.map((unit) => [unit.path, unit.normalizedLeaf]);
    expect(leaves(attempt.prepared.facts)).toEqual(leaves(oracle.facts));
    expect(attempt.prepared.facts.normalized.revision).toEqual(oracle.facts.normalized.revision);
  });

  it("bounds unresolved-query successor work logarithmically from twenty-four to forty-eight owners", async () => {
    const measure = async (ownerCount: number) => {
      const accepted = await materialFromSource(
        source(
          ["app/main.ts", "export const main = 1;"],
          ["app/clean.ts", "export const clean = 1;"],
          ...Array.from({ length: ownerCount }, (_, index) => {
            const id = String(index).padStart(3, "0");
            return [
              `app/stable-${id}.ts`,
              `import { missing } from "./missing-${id}.js"; export const stable${id} = missing;`,
            ] as [string, string];
          }),
        ),
        0,
      );
      const preparer = createColdProjectRevisionPreparer(provider(accepted));
      const recovery = await preparer.recover(
        recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      if (recovery.kind !== "recovered") throw new TypeError("expected recovery");
      expect(decodedAnalysisCacheStatusV1(preparer).pinnedEntries).toBe(1);
      const attempt = await preparer.prepare(
        await replaceSourcePathRequest(
          accepted,
          "app/clean.ts",
          'import { missing } from "./new-missing.js"; export const clean = missing;',
        ),
        new AbortController().signal,
      );
      if (attempt.kind !== "prepared") throw new TypeError("expected prepared successor");
      return { work: attempt.work };
    };
    // Doubling 24 -> 48 adds one radix level to the read path; a per-owner scan
    // grows reads and comparisons by at least 24, beyond both slacks.
    const small = await measure(24);
    const large = await measure(48);
    expect(large.work.semanticInventories.inventoryOwnerLookups).toBe(
      small.work.semanticInventories.inventoryOwnerLookups,
    );
    expect(large.work.semanticInventories.inventoryRowsHashed).toBe(
      small.work.semanticInventories.inventoryRowsHashed,
    );
    expect(large.work.semanticInventories.inventoryNodesRead).toBeLessThanOrEqual(
      small.work.semanticInventories.inventoryNodesRead + 8,
    );
    expect(small.work.semanticInventories.inventoryComparisons).toBeGreaterThan(0);
    expect(large.work.semanticInventories.inventoryComparisons).toBeLessThanOrEqual(
      small.work.semanticInventories.inventoryComparisons + 8,
    );
    expect(large.work.queryUseSiteRowsHashed).toBe(0);
    expect(large.work.routerActionUseSiteRowsHashed).toBe(0);
  }, 15_000);

  it("scales semantic work with affected owners while project size stays fixed", async () => {
    const importers = Array.from(
      { length: 8 },
      (_, index) =>
        [
          `app/consumer-${String(index).padStart(2, "0")}.ts`,
          `import { value } from "./target"; export const consumer${index} = value();`,
        ] as [string, string],
    );
    const accepted = await materialFromSource(
      source(
        ["app/isolated.ts", "export function isolated(): number { return 1; }"],
        ["app/stable.ts", "export const stable = 1;"],
        ["app/target.ts", "export function value(): number { return 1; }"],
        ...importers,
      ),
      0,
    );
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    expect(
      (
        await preparer.recover(
          recoveryBasis(accepted),
          "accepted-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");
    const measure = async (path: string, text: string) => {
      PARSED_PATHS.length = 0;
      const attempt = await preparer.prepare(
        await replaceSourcePathRequest(accepted, path, text),
        new AbortController().signal,
      );
      if (attempt.kind !== "prepared") throw new TypeError(`expected prepared ${path}`);
      const parsedPaths = [...PARSED_PATHS];
      preparer.releasePrepared(attempt.prepared);
      return { attempt, parsedPaths };
    };
    const isolated = await measure(
      "app/isolated.ts",
      "export function isolated(): number { return 2; }",
    );
    const fanout = await measure(
      "app/target.ts",
      'export function value(): string { return "next"; }',
    );

    expect(isolated.attempt.prepared.facts.source.manifest.fileCount).toBe(
      fanout.attempt.prepared.facts.source.manifest.fileCount,
    );
    expect(isolated.attempt.work.changedSourceUnits).toBe(1);
    expect(fanout.attempt.work.changedSourceUnits).toBe(1);
    expect(isolated.attempt.prepared.facts.impact.affectedPaths).toEqual(["app/isolated.ts"]);
    expect(fanout.attempt.prepared.facts.impact.affectedPaths).toEqual([
      ...importers.map(([path]) => path),
      "app/target.ts",
    ]);
    expect(isolated.attempt.work.affectedSourceUnits).toBe(1);
    expect(fanout.attempt.work.affectedSourceUnits).toBe(importers.length + 1);
    expect(isolated.attempt.work.affectedSubjects).toBe(1);
    expect(fanout.attempt.work.affectedSubjects).toBe(importers.length + 1);
    expect(isolated.attempt.work.parsedSourceUnits).toBe(isolated.parsedPaths.length);
    expect(fanout.attempt.work.parsedSourceUnits).toBe(fanout.parsedPaths.length);
    expect(fanout.attempt.work.semanticInventories.inventoryOwnerLookups).toBeGreaterThan(
      isolated.attempt.work.semanticInventories.inventoryOwnerLookups,
    );
    for (const work of [isolated.attempt.work, fanout.attempt.work]) {
      expect(Object.isFrozen(work)).toBe(true);
      expect(() => {
        (work as { changedSourceUnits: number }).changedSourceUnits = 99;
      }).toThrow(TypeError);
    }
  }, 15_000);

  it("evicts decoded analysis outside the selected byte budget while retaining the current root", async () => {
    const h0 = await material("0", 0);
    const h1 = await material("1", 1, h0);
    const h2 = await material("2", 2, h1);
    const transitions = [h1, h2].map((to, index) =>
      sourceCompleteAcceptedTransitionV3({
        revision: 3,
        kind: "successor",
        from: endpoint(index === 0 ? h0 : h1),
        to: endpoint(to),
        correspondenceId: to.correspondence!.correspondenceId,
      }),
    );
    const base = provider(h2, [h0, h1, h2]);
    const preparer = createColdProjectRevisionPreparer(base, {
      decodedAnalysisCacheBytes: 25_000,
    });
    const recovery = await preparer.recover(
      { kind: "native-reconciliation", request: await nativeRecoveryRequest(h0, h2, transitions) },
      "acknowledged-content-facts-missing",
      new AbortController().signal,
    );
    expect(recovery.kind).toBe("recovered");
    const status = decodedAnalysisCacheStatusV1(preparer);
    expect(status.retainedBytes).toBeLessThanOrEqual(status.budgetBytes);
    expect(status.entries).toBe(1);
    // Only floor/current analysis is loaded; the intermediate transition is
    // validated from its retained authority record without decoding analysis.
    expect(status.evictions).toBeGreaterThanOrEqual(1);
    expect(
      (
        await preparer.recover(
          recoveryBasis(h2),
          "accepted-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");
  });

  it("pins an over-budget prepared candidate through acceptance before pruning its predecessor", async () => {
    const initial = await materialFromSource(source(["app/main.ts", "export const value = 1;"]), 0);
    const advancing = advancingProvider(initial);
    const preparer = createColdProjectRevisionPreparer(advancing, {
      decodedAnalysisCacheBytes: 2_000,
    });
    expect(
      (
        await preparer.recover(
          recoveryBasis(initial),
          "accepted-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");
    const attempt = await preparer.prepare(
      await replaceSourcePathRequest(
        initial,
        "app/main.ts",
        `export const value = ${JSON.stringify("x".repeat(8_000))};`,
      ),
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    const beforeCommit = decodedAnalysisCacheStatusV1(preparer);
    expect(beforeCommit.retainedBytes).toBeGreaterThan(beforeCommit.budgetBytes);
    expect(beforeCommit.pinnedEntries).toBeGreaterThanOrEqual(2);
    const accepted = acceptPreparedSuccessor(attempt);
    advancing.advance(accepted);
    expect(() => preparer.retainAccepted(attempt.prepared, accepted.accepted)).not.toThrow();
    const afterCommit = decodedAnalysisCacheStatusV1(preparer);
    expect(afterCommit.pinnedEntries).toBe(1);
    expect(afterCommit.entries).toBe(1);
    expect(afterCommit.evictions).toBeGreaterThan(0);
    expect(
      (
        await preparer.prepare(
          await replaceSourcePathRequest(
            accepted,
            "app/main.ts",
            `export const value = ${JSON.stringify("y".repeat(8_000))};`,
          ),
          new AbortController().signal,
        )
      ).kind,
    ).toBe("prepared");
  });

  it("retains an accepted opening for the first native edit without recovery", async () => {
    const projectSource = source(["app/main.ts", "export function value(): number { return 1; }"]);
    const projectAssets = assets();
    let current: ColdAcceptedMaterial | null = null;
    const preparer = createColdProjectRevisionPreparer({
      readCatalogRecords: () => new Map(),
      accepted: () => current?.accepted ?? null,
      async loadAccepted() {
        return { kind: "missing" };
      },
    });
    const opening = await preparer.prepare(
      {
        kind: "project-opening",
        source: projectSource,
        assets: projectAssets,
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    expect(opening.kind).toBe("prepared");
    if (opening.kind !== "prepared") return;
    current = await materialFromSource(projectSource, 0, undefined, projectAssets);
    preparer.retainAccepted(opening.prepared, current.accepted);

    const basis = await nativeRecoveryRequest(current, current, []);
    const firstNativeEdit = await preparer.prepare(
      await nativeObservation(
        basis,
        source(["app/main.ts", "export function value(): number { return 2; }"]),
        current.assets,
      ),
      new AbortController().signal,
    );
    expect(firstNativeEdit).toMatchObject({ kind: "prepared", mode: "warm" });
    if (firstNativeEdit.kind === "prepared") {
      preparer.releasePrepared(firstNativeEdit.prepared);
    }
  });

  it("retains consecutive native successors across an advancing acknowledgement floor", async () => {
    const initial = await material("1", 0);
    const advancing = advancingProvider(initial);
    const preparer = createColdProjectRevisionPreparer(advancing);
    const firstBasis = await nativeRecoveryRequest(initial, initial, []);
    expect(
      (
        await preparer.recover(
          { kind: "native-reconciliation", request: firstBasis },
          "accepted-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");

    const first = await preparer.prepare(
      await nativeObservation(
        firstBasis,
        source(["app/main.ts", "export function value(): number { return 2; }"]),
        initial.assets,
      ),
      new AbortController().signal,
    );
    expect(first.kind).toBe("prepared");
    if (first.kind !== "prepared") return;
    const acceptedFirst = acceptPreparedSuccessor(first);
    advancing.advance(acceptedFirst);
    preparer.retainAccepted(first.prepared, acceptedFirst.accepted);

    const secondBasis = await nativeRecoveryRequest(acceptedFirst, acceptedFirst, []);
    const second = await preparer.prepare(
      await nativeObservation(
        secondBasis,
        source(["app/main.ts", "export function value(): number { return 3; }"]),
        acceptedFirst.assets,
      ),
      new AbortController().signal,
    );
    expect(second).toMatchObject({ kind: "prepared", mode: "warm" });
    if (second.kind === "prepared") preparer.releasePrepared(second.prepared);
  });

  it("keeps the current head and the one before it; recovery keeps an older floor for the next preparation", async () => {
    const initial = await material("1", 0);
    const advancing = advancingProvider(initial);
    const preparer = createColdProjectRevisionPreparer(advancing);
    expect(
      (
        await preparer.recover(
          {
            kind: "native-reconciliation",
            request: await nativeRecoveryRequest(initial, initial, []),
          },
          "accepted-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");
    const heads = [initial];
    for (let value = 2; value <= 11; value += 1) {
      const attempt = await preparer.prepare(
        await replaceSourceRequest(
          heads.at(-1)!,
          `export function value(): number { return ${value}; }`,
        ),
        new AbortController().signal,
      );
      expect(attempt.kind).toBe("prepared");
      if (attempt.kind !== "prepared") return;
      const accepted = acceptPreparedSuccessor(attempt);
      advancing.advance(accepted);
      preparer.retainAccepted(attempt.prepared, accepted.accepted);
      heads.push(accepted);
    }
    // heads[10] is current and heads[9] the one earlier head kept.
    const observeFrom = async (floor: number) => {
      const transitions = heads.slice(floor + 1).map((to, index) =>
        sourceCompleteAcceptedTransitionV3({
          revision: 3,
          kind: "successor",
          from: endpoint(heads[floor + index]!),
          to: endpoint(to),
          correspondenceId: to.correspondence!.correspondenceId,
        }),
      );
      const basis = await nativeRecoveryRequest(heads[floor]!, heads.at(-1)!, transitions);
      return nativeObservation(
        basis,
        source(
          ["app/main.ts", new TextDecoder().decode(heads[floor]!.source.files[0]!.bytes)],
          ["app/other.ts", "export const other = 1;"],
        ),
        heads[floor]!.assets,
      );
    };
    const prepareFrom = async (request: NativeReconciliationRequest) => {
      const attempt = await preparer.prepare(request, new AbortController().signal);
      if (attempt.kind === "prepared") preparer.releasePrepared(attempt.prepared);
      return attempt;
    };
    expect(await prepareFrom(await observeFrom(9))).toMatchObject({ kind: "prepared" });
    // A floor two heads back is derived by native recovery, which keeps it beside the head.
    const older = await observeFrom(8);
    expect(await prepareFrom(older)).toMatchObject({
      kind: "cold-required",
      reason: "acknowledged-content-facts-missing",
    });
    expect(
      (
        await preparer.recover(
          { kind: "native-reconciliation", request: older },
          "acknowledged-content-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");
    expect(await prepareFrom(older)).toMatchObject({ kind: "prepared", mode: "warm" });
  });

  it("makes a retained revision current at once and lets go of what it displaced at settleRetention, or before the next preparation", async () => {
    const text = (value: number) => `export function value(): number { return ${value}; }`;
    const initial = await materialFromSource(source(["app/main.ts", text(1)]), 0);
    const advancing = advancingProvider(initial);
    const preparer = createColdProjectRevisionPreparer(advancing);
    await preparer.recover(
      recoveryBasis(initial),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    const cache = projectAnalysisCacheOfV1(preparer)!;
    const pinned = () => cache.status().pinnedEntries;
    let head = initial;
    const prepare = (value: number) =>
      replaceSourcePathRequest(head, "app/main.ts", text(value)).then((request) =>
        preparer.prepare(request, new AbortController().signal),
      );
    const commit = (attempt: Awaited<ReturnType<typeof prepare>>) => {
      if (attempt.kind !== "prepared") throw new Error(JSON.stringify(attempt.kind));
      head = acceptPreparedSuccessor(attempt);
      advancing.advance(head);
      preparer.retainAccepted(attempt.prepared, head.accepted);
    };
    commit(await prepare(2));
    preparer.settleRetention();
    const settled = pinned();
    commit(await prepare(3));
    // The displaced head stays pinned until the retention settles; settling twice settles once.
    expect(pinned()).toBe(settled + 1);
    preparer.settleRetention();
    expect(pinned()).toBe(settled);
    preparer.settleRetention();
    expect(pinned()).toBe(settled);
    // A save that arrives before the retention settled prepares warm on the retained revision; the
    // preparation settles it first.
    commit(await prepare(4));
    expect(pinned()).toBe(settled + 1);
    const next = await prepare(5);
    expect(next).toMatchObject({ kind: "prepared", mode: "warm" });
    if (next.kind !== "prepared") return;
    preparer.releasePrepared(next.prepared);
    expect(pinned()).toBe(settled);
  });

  it("resolves a warm normalized tree lineage past its layer limit like a cold derivation", async () => {
    const others = Array.from(
      { length: 24 },
      (_, index) => [`app/m${index}.ts`, `export const m${index} = ${index};`] as [string, string],
    );
    const text = (value: number) => `export function value(): number { return ${value}; }`;
    const initial = await materialFromSource(source(["app/main.ts", text(1)], ...others), 0);
    const advancing = advancingProvider(initial);
    const preparer = createColdProjectRevisionPreparer(advancing);
    await preparer.recover(
      recoveryBasis(initial),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    // A successor resolves through at most 16 layers; 20 successors cross the limit once.
    let head = initial;
    let last: PreparedAttempt | undefined;
    for (let value = 2; value <= 21; value += 1) {
      const attempt = await preparer.prepare(
        await replaceSourcePathRequest(head, "app/main.ts", text(value)),
        new AbortController().signal,
      );
      expect(attempt).toMatchObject({ kind: "prepared", mode: "warm" });
      if (attempt.kind !== "prepared") return;
      head = acceptPreparedSuccessor(attempt);
      advancing.advance(head);
      preparer.retainAccepted(attempt.prepared, head.accepted);
      last = attempt;
    }
    const cold = await materialFromSource(source(["app/main.ts", text(21)], ...others), 0);
    const warm = last!.prepared.facts.normalized;
    expect(warm.revision).toEqual(cold.normalized.revision);
    expect(warm.nodes).toEqual(cold.normalized.nodes);
    expect(warm.nodes.length).toBeGreaterThan(2);
  });

  it("derives each authored-site roster once and reuses the accepted one as the next previous roster", async () => {
    const initial = await material("1", 0);
    const advancing = advancingProvider(initial);
    const preparer = createColdProjectRevisionPreparer(advancing);
    await preparer.recover(
      recoveryBasis(initial),
      "accepted-facts-missing",
      new AbortController().signal,
    );

    const first = await preparer.prepare(
      await replaceSourceRequest(initial, "export function value(): number { return 2; }"),
      new AbortController().signal,
    );
    expect(first.kind).toBe("prepared");
    if (first.kind !== "prepared" || first.prepared.authoredSites === undefined) {
      throw new TypeError("expected a prepared successor with authored sites");
    }
    const firstNext = first.prepared.authoredSites.nextRoster;
    // Owner preparation asks for the same fact carrier and head and receives the same value.
    expect(factAuthoredSiteRosterV1(first.prepared.facts.derived, firstNext.head)).toBe(firstNext);
    const acceptedFirst = acceptPreparedSuccessor(first);
    advancing.advance(acceptedFirst);
    preparer.retainAccepted(first.prepared, acceptedFirst.accepted);

    const second = await preparer.prepare(
      await replaceSourceRequest(acceptedFirst, "export function value(): number { return 3; }"),
      new AbortController().signal,
    );
    expect(second.kind).toBe("prepared");
    if (second.kind !== "prepared" || second.prepared.authoredSites === undefined) {
      throw new TypeError("expected a prepared successor with authored sites");
    }
    // The accepted head's roster is the exact value the first edit derived, not a re-derivation.
    expect(second.prepared.authoredSites.previousRoster).toBe(firstNext);
    expect(firstNext.rosterId).toBe(
      deriveAuthenticatedAuthoredSiteRoster(
        first.prepared.facts.derived,
        acceptedFirst.accepted.head,
      ).rosterId,
    );

    // Another head for the same carrier derives anew and names that head.
    const otherHead = Object.freeze({ ...firstNext.head, seq: firstNext.head.seq + 7 });
    const rebound = factAuthoredSiteRosterV1(first.prepared.facts.derived, otherHead);
    expect(rebound).not.toBe(firstNext);
    expect(rebound.head).toEqual(otherHead);
    expect(rebound.rosterId).toBe(
      deriveAuthenticatedAuthoredSiteRoster(first.prepared.facts.derived, otherHead).rosterId,
    );
    expect(rebound.rosterId).not.toBe(firstNext.rosterId);
    // Another carrier over the same files is a new input: it derives, with provenance checked.
    const copy = Object.freeze({ ...first.prepared.facts.derived });
    const copied = factAuthoredSiteRosterV1(copy, firstNext.head);
    expect(copied).not.toBe(firstNext);
    expect(copied.rosterId).toBe(firstNext.rosterId);
    // An unfrozen carrier is never retained.
    const mutable = { ...first.prepared.facts.derived };
    expect(factAuthoredSiteRosterV1(mutable, firstNext.head)).not.toBe(
      factAuthoredSiteRosterV1(mutable, firstNext.head),
    );
    preparer.releasePrepared(second.prepared);
  });

  it("retains mixed-ingress native authority without narrowing it for an uncommitted attempt", async () => {
    const initial = await materialFromSource(
      source(
        ["app/main.ts", "export const value = 1;"],
        ["app/native.ts", "export const native = 10;"],
      ),
      0,
    );
    const advancing = advancingProvider(initial);
    const preparer = createColdProjectRevisionPreparer(advancing);
    const initialBasis = await nativeRecoveryRequest(initial, initial, []);
    expect(
      (
        await preparer.recover(
          { kind: "native-reconciliation", request: initialBasis },
          "accepted-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");

    const agent = await preparer.prepare(
      await replaceSourcePathRequest(initial, "app/main.ts", "export const value = 2;"),
      new AbortController().signal,
    );
    expect(agent.kind).toBe("prepared");
    if (agent.kind !== "prepared") return;
    const acceptedAgent = acceptPreparedSuccessor(agent);
    advancing.advance(acceptedAgent);
    preparer.retainAccepted(agent.prepared, acceptedAgent.accepted);

    const advancedFloor = await nativeRecoveryRequest(acceptedAgent, acceptedAgent, []);
    const uncommitted = await preparer.prepare(
      await nativeObservation(
        advancedFloor,
        source(
          ["app/main.ts", "export const value = 2;"],
          ["app/native.ts", "export const native = 11;"],
        ),
        acceptedAgent.assets,
      ),
      new AbortController().signal,
    );
    expect(uncommitted.kind).toBe("prepared");
    if (uncommitted.kind !== "prepared") return;
    preparer.releasePrepared(uncommitted.prepared);

    const transition = sourceCompleteAcceptedTransitionV3({
      revision: 3,
      kind: "successor",
      from: endpoint(initial),
      to: endpoint(acceptedAgent),
      correspondenceId: acceptedAgent.correspondence!.correspondenceId,
    });
    const retainedFloor = await nativeRecoveryRequest(initial, acceptedAgent, [transition]);
    const retained = await preparer.prepare(
      await nativeObservation(
        retainedFloor,
        source(
          ["app/main.ts", "export const value = 1;"],
          ["app/native.ts", "export const native = 12;"],
        ),
        initial.assets,
      ),
      new AbortController().signal,
    );
    expect(retained).toMatchObject({ kind: "prepared", mode: "warm" });
    if (retained.kind === "prepared") preparer.releasePrepared(retained.prepared);
  });

  it("leases equal-content candidates by exact carrier and accepts an A-B-A sequence", async () => {
    const original = "export const value = 1;";
    const initial = await materialFromSource(source(["app/main.ts", original]), 0);
    const advancing = advancingProvider(initial);
    const preparer = createColdProjectRevisionPreparer(advancing, {
      decodedAnalysisCacheBytes: 64_000,
    });
    expect(
      (
        await preparer.recover(
          recoveryBasis(initial),
          "accepted-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");
    const requestB = await replaceSourcePathRequest(
      initial,
      "app/main.ts",
      "export const value = 2;",
    );
    const firstB = await preparer.prepare(requestB, new AbortController().signal);
    const secondB = await preparer.prepare(requestB, new AbortController().signal);
    expect(firstB.kind).toBe("prepared");
    expect(secondB.kind).toBe("prepared");
    if (firstB.kind !== "prepared" || secondB.kind !== "prepared") return;
    expect(firstB.prepared.facts).not.toBe(secondB.prepared.facts);
    const acceptedB = acceptPreparedSuccessor(firstB);
    advancing.advance(acceptedB);
    expect(() => preparer.retainAccepted(firstB.prepared, acceptedB.accepted)).not.toThrow();
    expect(() => preparer.releasePrepared(secondB.prepared)).not.toThrow();

    const toA = await preparer.prepare(
      await replaceSourcePathRequest(acceptedB, "app/main.ts", original),
      new AbortController().signal,
    );
    expect(toA.kind).toBe("prepared");
    if (toA.kind !== "prepared") return;
    const acceptedA = acceptPreparedSuccessor(toA);
    advancing.advance(acceptedA);
    expect(() => preparer.retainAccepted(toA.prepared, acceptedA.accepted)).not.toThrow();
    expect(decodedAnalysisCacheStatusV1(preparer).pinnedEntries).toBe(1);
  });

  it("returns repeated abandoned oversized candidate leases to the current cache footprint", async () => {
    const initial = await materialFromSource(source(["app/main.ts", "export const value = 1;"]), 0);
    const preparer = createColdProjectRevisionPreparer(provider(initial), {
      decodedAnalysisCacheBytes: 7_000,
    });
    expect(
      (
        await preparer.recover(
          recoveryBasis(initial),
          "accepted-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");
    const baseline = decodedAnalysisCacheStatusV1(preparer);
    for (let index = 0; index < 3; index += 1) {
      const attempt = await preparer.prepare(
        await replaceSourcePathRequest(
          initial,
          "app/main.ts",
          `export const value = ${JSON.stringify(`${index}:${"x".repeat(8_000)}`)};`,
        ),
        new AbortController().signal,
      );
      expect(attempt.kind).toBe("prepared");
      if (attempt.kind !== "prepared") return;
      expect(decodedAnalysisCacheStatusV1(preparer).retainedBytes).toBeGreaterThan(
        baseline.budgetBytes,
      );
      preparer.releasePrepared(attempt.prepared);
      expect(decodedAnalysisCacheStatusV1(preparer)).toMatchObject({
        retainedBytes: baseline.retainedBytes,
        pinnedEntries: baseline.pinnedEntries,
        entries: baseline.entries,
      });
    }
  });

  it("pins cold-rebuilt accepted facts when the decoded budget is smaller", async () => {
    const paths = Array.from({ length: 6 }, (_, index) => `app/page-${index}.ts`);
    const accepted = await materialFromSource(
      source(
        ...paths.map(
          (path, index) =>
            [
              path,
              index === 0
                ? `import { value1 } from "./page-1.js"; export const value0 = value1 + ${JSON.stringify("x".repeat(2_000))};`
                : `export const value${index} = ${JSON.stringify("x".repeat(2_000))};`,
            ] as [string, string],
        ),
      ),
      0,
    );
    const preparer = createColdProjectRevisionPreparer(provider(accepted), {
      decodedAnalysisCacheBytes: 8_000,
    });
    const recovery = await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(recovery.kind).toBe("recovered");
    if (recovery.kind !== "recovered") return;
    for (const path of paths) {
      expect(retainedCurrentOwnerFactsV1(recovery.recovered[0]!.facts, path)?.path).toBe(path);
    }
    const status = decodedAnalysisCacheStatusV1(preparer);
    expect(status.retainedBytes).toBeGreaterThan(status.budgetBytes);
    expect(status.pinnedEntries).toBe(1);
    const successor = await preparer.prepare(
      await replaceSourcePathRequest(
        accepted,
        "app/page-5.ts",
        `export const value5 = ${JSON.stringify("y".repeat(2_000))};`,
      ),
      new AbortController().signal,
    );
    expect(successor.kind).toBe("prepared");
    const afterSuccessor = decodedAnalysisCacheStatusV1(preparer);
    expect(afterSuccessor.pinnedEntries).toBeGreaterThanOrEqual(2);
    expect(afterSuccessor.evictions).toBeGreaterThanOrEqual(status.evictions);
  });

  it("enforces one decoded budget across A to B to A accepted roots", async () => {
    const a = await materialFromSource(
      source(
        ...Array.from(
          { length: 4 },
          (_, index) =>
            [
              `app/a-${index}.ts`,
              `export const a${index} = ${JSON.stringify("a".repeat(1_000))};`,
            ] as [string, string],
        ),
      ),
      0,
    );
    const b = await materialFromSource(
      source(
        ...Array.from(
          { length: 4 },
          (_, index) =>
            [
              `app/b-${index}.ts`,
              `export const b${index} = ${JSON.stringify("b".repeat(1_000))};`,
            ] as [string, string],
        ),
      ),
      1,
      a,
    );
    let current = a;
    const base = provider(a, [a, b]);
    const preparer = createColdProjectRevisionPreparer(
      {
        ...base,
        accepted: () => current.accepted,
      },
      { decodedAnalysisCacheBytes: 62_000 },
    );
    for (const selected of [a, b, a]) {
      current = selected;
      const recovery = await preparer.recover(
        recoveryBasis(selected),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      expect(recovery.kind).toBe("recovered");
      if (recovery.kind !== "recovered") continue;
      for (const unit of recovery.recovered[0]!.facts.semanticUnits) {
        if (unit.unitKind === "asset") continue;
        expect(retainedCurrentOwnerFactsV1(recovery.recovered[0]!.facts, unit.path)?.path).toBe(
          unit.path,
        );
      }
      const status = decodedAnalysisCacheStatusV1(preparer);
      expect(status.retainedBytes).toBeLessThanOrEqual(status.budgetBytes);
    }
    expect(decodedAnalysisCacheStatusV1(preparer).evictions).toBeGreaterThan(0);
  });

  it.each(["source-change", "native"] as const)(
    "%s drops a module edit that repairs to the accepted bytes",
    async (lane) => {
      const canonicalText = 'export function App() { return <div class="same" />; }';
      const aliasText = 'export function App() { return <div className="same" />; }';
      const accepted = await materialFromSource(source(["app/main.tsx", canonicalText]), 0);
      const nativeBasis = await nativeRecoveryRequest(accepted, accepted, []);
      // The className rewrite is the opt-in auto-repair.
      const preparer = createColdProjectRevisionPreparer(provider(accepted), { autoRepair: true });
      const recovered = await preparer.recover(
        lane === "native"
          ? { kind: "native-reconciliation", request: nativeBasis }
          : recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      expect(recovered.kind).toBe("recovered");
      if (recovered.kind !== "recovered") return;
      const request =
        lane === "native"
          ? await nativeObservation(
              nativeBasis,
              source(["app/main.tsx", aliasText]),
              accepted.assets,
            )
          : await replaceSourceRequest(accepted, aliasText);
      resetContentIndexTrace();
      PARSED_PATHS.length = 0;
      const attempt = await preparer.prepare(request, new AbortController().signal);
      expect(attempt.kind).toBe(lane === "source-change" ? "normalized-source-noop" : "prepared");
      if (lane === "source-change") {
        expect(attempt.kind).toBe("normalized-source-noop");
        if (attempt.kind !== "normalized-source-noop" || request.kind !== "project-source") return;
        expect(attempt.snapshot).toEqual(request.change.basis);
        expect(Object.isFrozen(attempt.snapshot)).toBe(true);
        // The agent's copy says `className`; the accepted bytes say `class`.
        expect(attempt.rewrittenPaths).toEqual(["app/main.tsx"]);
        expect(CONTENT_INDEX_TRACE.lookups).toContain("app/main.tsx");
        expect(attempt.work.contentProjection.contentIndexUnitsRead).toBeGreaterThan(0);
        expect(attempt.work.contentProjection.sourceUnitsCompared).toBeGreaterThan(0);
        // Normalization of the agent's bytes runs before the span-edit repair.
        expect(PARSED_PATHS.filter((path) => path === "app/main.tsx").length).toBeGreaterThan(1);
        expect(attempt.work.parsedSourceUnits).toBe(PARSED_PATHS.length);
        return;
      }
      if (attempt.kind !== "prepared") return;
      expect(attempt.prepared.occurrenceRequest).toMatchObject({
        kind: "successor",
        sourceDelta: { mutations: [] },
      });
      expect(attempt.prepared.facts.source).toBe(recovered.recovered.at(-1)!.facts.source);
      expect(attempt.prepared.rewrittenPaths).toEqual(["app/main.tsx"]);
      expect(CONTENT_INDEX_TRACE.lookups).toContain("app/main.tsx");
      expect(attempt.work.contentProjection.contentIndexUnitsRead).toBeGreaterThan(0);
      expect(attempt.work.contentProjection.sourceUnitsCompared).toBeGreaterThan(0);
      expect(PARSED_PATHS.filter((path) => path === "app/main.tsx").length).toBeGreaterThanOrEqual(
        1,
      );
      expect(attempt.work.parsedSourceUnits).toBe(PARSED_PATHS.length);
    },
  );

  it("drops only normalization-equivalent members from a mixed source change", async () => {
    const canonicalText = 'export function App() { return <div class="same" />; }';
    const accepted = await materialFromSource(
      source(["app/main.tsx", canonicalText], ["app/value.ts", "export const value = 1;"]),
      0,
    );
    // The className rewrite is the opt-in auto-repair.
    const preparer = createColdProjectRevisionPreparer(provider(accepted), { autoRepair: true });
    const recovered = await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(recovered.kind).toBe("recovered");
    if (recovered.kind !== "recovered") return;
    const main = accepted.source.files.find((file) => file.path === "app/main.tsx")!;
    const value = accepted.source.files.find((file) => file.path === "app/value.ts")!;
    const request = {
      kind: "project-source",
      change: {
        kind: "source-change",
        version: 1,
        basis: {
          revision: 3,
          accepted: {
            acceptedRevisionId: accepted.accepted.acceptedRevisionId,
            acceptedRecordId: accepted.accepted.acceptedRecordId,
          },
          head: accepted.accepted.head,
          derivationContextId: context().id,
        },
        changes: [
          {
            operation: "replace-source-unit",
            path: main.path,
            expectedContentHash: await sourceContentHash(main.bytes),
            source: E.encode('export function App() { return <div className="same" />; }'),
          },
          {
            operation: "replace-source-unit",
            path: value.path,
            expectedContentHash: await sourceContentHash(value.bytes),
            source: E.encode("export const value = 2;"),
          },
        ],
      },
      derivationContext: context(),
    } as unknown as PreparationRequest;

    const attempt = await preparer.prepare(request, new AbortController().signal);
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    expect(attempt.prepared.occurrenceRequest).toMatchObject({
      kind: "successor",
      sourceDelta: { mutations: [{ path: "app/value.ts" }] },
    });
    expect(attempt.prepared.facts.impact.changedPaths).toEqual(["app/value.ts"]);
    expect(
      attempt.prepared.facts.source.source.files.find((file) => file.path === "app/main.tsx")
        ?.bytes,
    ).toEqual(main.bytes);
  });

  it.each(["native", "source-change"] as const)(
    "maintains sequential query and Router add/change/remove through %s",
    async (lane) => {
      const prefix =
        'import { query, action } from "@solidjs/router"; async function load(): Promise<number> { "use server"; return 1; } async function saveLoad(): Promise<number> { "use server"; return 2; } ';
      const app = (body: string) => `export function App() { ${body} }`;
      const states = {
        A: "return <div />;",
        B: 'const item = query(load, "item"); const save = action(load); const value = item(); return <button onClick={save}>{value}</button>;',
        C: 'const item = query(load, "item-v2"); const save = action(saveLoad); return <button onClick={save}>{item()}</button>;',
      } as const;
      const stableText = `${prefix}export function Stable() { const stableItem = query(load, "stable"); const stableSave = action(load); return <button onClick={stableSave}>{stableItem()}</button>; }`;
      const text = (body: string) => `${prefix}${app(body)}`;
      const project = (body: string) =>
        source(["app/main.tsx", text(body)], ["app/stable.tsx", stableText]);
      let current = await materialFromSource(project(states.A), 0);
      const advancing = advancingProvider(current);
      const preparer = createColdProjectRevisionPreparer(advancing);
      let openingEvidence: ReturnType<typeof retainedSemanticInventoryEvidenceV1>;
      let openingMainProvenance: string | undefined;

      for (const [state, body] of [
        ["B", states.B],
        ["C", states.C],
        ["A", states.A],
      ] as const) {
        const nativeBasis =
          lane === "native" ? await nativeRecoveryRequest(current, current, []) : undefined;
        const recovered = await preparer.recover(
          nativeBasis === undefined
            ? recoveryBasis(current)
            : { kind: "native-reconciliation", request: nativeBasis },
          "accepted-facts-missing",
          new AbortController().signal,
        );
        expect(recovered.kind).toBe("recovered");
        if (recovered.kind !== "recovered") return;
        const beforeFacts = recovered.recovered.at(-1)!.facts;
        const beforeEvidence = retainedSemanticInventoryEvidenceV1(beforeFacts)!;
        openingEvidence ??= beforeEvidence;
        openingMainProvenance ??= inventoryOwnerEvidence(
          beforeEvidence.references.root as InventoryEvidenceNode,
          "app/main.tsx",
        )?.provenanceId;

        const template = await replaceSourceRequest(current, text(body));
        if (template.kind !== "project-source") return;
        const request =
          lane === "native"
            ? await nativeObservation(
                nativeBasis!,
                project(body),
                current.assets,
                current.accepted.head.seq + 2,
              )
            : template;
        const attempt = await preparer.prepare(request, new AbortController().signal);
        expect(attempt.kind).toBe("prepared");
        if (attempt.kind !== "prepared") return;
        const oracle = await deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: project(body),
            assets: current.assets,
            derivationContext: context(),
            changedSourcePaths: ["app/main.tsx"],
            changedAssetPaths: [],
          },
          new AbortController().signal,
        );
        expectSemanticInventoryOracle(attempt, oracle);
        expect(attempt.prepared.facts.queries).toEqual(oracle.facts.queries);
        expect(attempt.prepared.facts.routerActions).toEqual(oracle.facts.routerActions);

        const beforeStableQueries = beforeFacts.queries.filter(
          (row) => row.path === "app/stable.tsx",
        );
        const beforeStableActions = beforeFacts.routerActions.filter(
          (row) => row.path === "app/stable.tsx",
        );
        const afterStableQueries = attempt.prepared.facts.queries.filter(
          (row) => row.path === "app/stable.tsx",
        );
        const afterStableActions = attempt.prepared.facts.routerActions.filter(
          (row) => row.path === "app/stable.tsx",
        );
        expect(afterStableQueries).toHaveLength(beforeStableQueries.length);
        expect(afterStableActions).toHaveLength(beforeStableActions.length);
        afterStableQueries.forEach((row, index) => expect(row).toBe(beforeStableQueries[index]));
        afterStableActions.forEach((row, index) => expect(row).toBe(beforeStableActions[index]));

        const afterEvidence = retainedSemanticInventoryEvidenceV1(attempt.prepared.facts)!;
        expect(
          inventoryOwnerEvidence(
            afterEvidence.queries.root as InventoryEvidenceNode,
            "app/stable.tsx",
          ),
        ).toBe(
          inventoryOwnerEvidence(
            beforeEvidence.queries.root as InventoryEvidenceNode,
            "app/stable.tsx",
          ),
        );
        expect(
          inventoryOwnerEvidence(
            afterEvidence.routerActions.root as InventoryEvidenceNode,
            "app/stable.tsx",
          ),
        ).toBe(
          inventoryOwnerEvidence(
            beforeEvidence.routerActions.root as InventoryEvidenceNode,
            "app/stable.tsx",
          ),
        );

        const mainQueries = attempt.prepared.facts.queries.filter(
          (row) => row.path === "app/main.tsx",
        );
        const mainActions = attempt.prepared.facts.routerActions.filter(
          (row) => row.path === "app/main.tsx",
        );
        const beforeMainQueries = beforeFacts.queries.filter((row) => row.path === "app/main.tsx");
        const beforeMainActions = beforeFacts.routerActions.filter(
          (row) => row.path === "app/main.tsx",
        );
        if (state === "A") {
          expect(beforeMainQueries.length).toBeGreaterThan(0);
          expect(beforeMainActions.length).toBeGreaterThan(0);
          expect(mainQueries).toEqual([]);
          expect(mainActions).toEqual([]);
          expect(afterEvidence.queries.rootId).toBe(openingEvidence!.queries.rootId);
          expect(afterEvidence.routerActions.rootId).toBe(openingEvidence!.routerActions.rootId);
          expect(
            inventoryOwnerEvidence(
              afterEvidence.references.root as InventoryEvidenceNode,
              "app/main.tsx",
            )?.provenanceId,
          ).toBe(openingMainProvenance);
        } else {
          expect(mainQueries.length).toBeGreaterThan(0);
          expect(mainActions.length).toBeGreaterThan(0);
          expect(mainQueries).not.toEqual(beforeMainQueries);
          expect(mainActions).not.toEqual(beforeMainActions);
          expect(
            inventoryOwnerEvidence(
              afterEvidence.references.root as InventoryEvidenceNode,
              "app/main.tsx",
            )?.provenanceId,
          ).toBe(
            inventoryOwnerEvidence(
              retainedSemanticInventoryEvidenceV1(oracle.facts)!.references
                .root as InventoryEvidenceNode,
              "app/main.tsx",
            )?.provenanceId,
          );
        }
        expect(attempt.work.queryUseSiteRowsHashed).toBe(0);
        expect(attempt.work.routerActionUseSiteRowsHashed).toBe(0);
        expect(attempt.work.correspondenceCanonicalRowsEncoded).toBe(0);
        expect(attempt.work.semanticInventories).toEqual(
          state === "B"
            ? {
                inventoryOwnerLookups: 7,
                inventoryRowsRead: 41,
                inventoryRowsHashed: 41,
                inventoryPathHashes: 14,
                inventoryNodeHashes: 18,
                inventoryNodesRead: 10,
                inventoryNodesReused: 0,
                inventoryNodesWritten: 18,
                inventoryChildSlotsRead: 288,
                inventoryComparisons: 6,
              }
            : state === "C"
              ? {
                  inventoryOwnerLookups: 7,
                  inventoryRowsRead: 39,
                  inventoryRowsHashed: 39,
                  inventoryPathHashes: 14,
                  inventoryNodeHashes: 18,
                  inventoryNodesRead: 12,
                  inventoryNodesReused: 0,
                  inventoryNodesWritten: 18,
                  inventoryChildSlotsRead: 288,
                  inventoryComparisons: 6,
                }
              : {
                  inventoryOwnerLookups: 7,
                  inventoryRowsRead: 21,
                  inventoryRowsHashed: 21,
                  inventoryPathHashes: 14,
                  inventoryNodeHashes: 12,
                  inventoryNodesRead: 12,
                  inventoryNodesReused: 0,
                  inventoryNodesWritten: 12,
                  inventoryChildSlotsRead: 256,
                  inventoryComparisons: 6,
                },
        );

        current = acceptPreparedSuccessor(attempt);
        advancing.advance(current);
      }
    },
    15_000,
  );

  it("rebuilds cross-file action references as one warm global closure", async () => {
    const actions = (value: number) =>
      `import { action } from "@solidjs/router"; async function saveImpl(): Promise<number> { "use server"; return ${value}; } export const save = action(saveImpl);`;
    const app =
      'import { save } from "./actions"; export function App() { save(); return <button onClick={save}>Save</button>; }';
    const accepted = await materialFromSource(
      source(["app/actions.ts", actions(1)], ["app/app.tsx", app]),
      0,
    );
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    const recovery = await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(recovery.kind).toBe("recovered");
    if (recovery.kind !== "recovered") return;
    const template = await replaceSourceRequest(accepted, "unused");
    if (template.kind !== "project-source") return;
    const prior = accepted.source.files.find((file) => file.path === "app/actions.ts")!;
    const request = {
      ...template,
      change: {
        ...template.change,
        changes: [
          {
            operation: "replace-source-unit",
            path: "app/actions.ts",
            expectedContentHash: await sourceContentHash(prior.bytes),
            source: E.encode(actions(2)),
          },
        ],
      },
    } as unknown as PreparationRequest;
    PARSED_PATHS.length = 0;
    const attempt = await preparer.prepare(request, new AbortController().signal);
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    const warmParsedPaths = [...PARSED_PATHS];
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(["app/actions.ts", actions(2)], ["app/app.tsx", app]),
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: ["app/actions.ts"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expect(attempt.work).toMatchObject({ mode: "warm", wholeProjectAffected: true });
    expect(new Set(warmParsedPaths.filter((path) => path.startsWith("app/")))).toEqual(
      new Set(["app/actions.ts"]),
    );
    const { derived: warmDerived, ...warmFacts } = attempt.prepared.facts;
    const { derived: coldDerived, ...coldFacts } = oracle.facts;
    expect(warmFacts).toEqual(coldFacts);
    expect(JSON.parse(JSON.stringify(warmDerived.files))).toEqual(
      JSON.parse(JSON.stringify(coldDerived.files)),
    );
    expect(attempt.prepared.facts.routerActions).toEqual(oracle.facts.routerActions);
    expectSemanticInventoryOracle(attempt, oracle);
  });

  it("publishes both sides of a changed call target in the one fixed-point closure", async () => {
    const a = (target: "b" | "c") =>
      `import { b } from "./b"; import { c } from "./c"; import { d } from "./d"; export function value(): number { return ${target}(); }`;
    const original = source(
      ["app/a.ts", a("b")],
      ["app/b.ts", "export function b(): number { return 1; }"],
      ["app/c.ts", "export function c(): number { return 2; }"],
      ["app/d.ts", "export function d(): number { return 3; }"],
      ["app/b-consumer.ts", 'import { b } from "./b"; export const bValue = b();'],
      ["app/c-consumer.ts", 'import { c } from "./c"; export const cValue = c();'],
      ["app/unrelated.ts", "export const unrelated = 3;"],
    );
    const accepted = await materialFromSource(original, 0);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    const recovery = await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(recovery.kind).toBe("recovered");
    if (recovery.kind !== "recovered") return;
    const prior = recovery.recovered[0]!.facts;
    const request = await replaceSourceRequest(accepted, a("c"));
    PARSED_PATHS.length = 0;
    const attempt = await preparer.prepare(request, new AbortController().signal);
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    expect(attempt.prepared.facts.impact).toEqual({
      changedPaths: ["app/a.ts"],
      affectedPaths: ["app/a.ts", "app/b.ts", "app/c.ts"],
      unchangedPaths: [
        "app/b-consumer.ts",
        "app/c-consumer.ts",
        "app/d.ts",
        "app/unrelated.ts",
        "public/pixel.png",
      ],
      relevantGaps: [],
    });
    expect(new Set(PARSED_PATHS.filter((path) => path.startsWith("app/")))).toEqual(
      new Set(["app/a.ts"]),
    );
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          ["app/a.ts", a("c")],
          ["app/b.ts", "export function b(): number { return 1; }"],
          ["app/c.ts", "export function c(): number { return 2; }"],
          ["app/d.ts", "export function d(): number { return 3; }"],
          ["app/b-consumer.ts", 'import { b } from "./b"; export const bValue = b();'],
          ["app/c-consumer.ts", 'import { c } from "./c"; export const cValue = c();'],
          ["app/unrelated.ts", "export const unrelated = 3;"],
        ),
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: ["app/a.ts"],
        changedAssetPaths: [],
        predecessorFacts: prior,
      },
      new AbortController().signal,
    );
    const { derived: warmDerived, ...warmFacts } = attempt.prepared.facts;
    const { derived: coldDerived, ...coldFacts } = oracle.facts;
    expect(warmFacts).toEqual(coldFacts);
    expect(JSON.parse(JSON.stringify(warmDerived.files))).toEqual(
      JSON.parse(JSON.stringify(coldDerived.files)),
    );
    expectSemanticInventoryOracle(attempt, oracle);
  });

  it("reclassifies an unchanged callable when its client reachability is removed", async () => {
    const beforeApp = [
      'import { standaloneHelper } from "./standalone-helper";',
      'export default function App() { return <main>{standaloneHelper("before")}</main>; }',
    ].join("\n");
    const helper = [
      "export function standaloneHelper(value: string): string {",
      "  return value;",
      "}",
    ].join("\n");
    const server = [
      '"use server";',
      'import { standaloneHelper } from "./standalone-helper";',
      "export function greeting(name: string): string {",
      "  return standaloneHelper(name);",
      "}",
    ].join("\n");
    const unusedServer = [
      '"use server";',
      "export function greeting(name: string): string {",
      "  return name;",
      "}",
    ].join("\n");
    const cases = [
      {
        afterApp: [
          'import { standaloneHelper } from "./standalone-helper";',
          "export default function App() { void standaloneHelper; return <main>after</main>; }",
        ].join("\n"),
        afterServer: server,
        retainsAnotherClient: false,
      },
      {
        afterApp: "export default function App() { return <main>after</main>; }",
        afterServer: server,
        retainsAnotherClient: false,
      },
      {
        afterApp: "export default function App() { return <main>after</main>; }",
        afterServer: server,
        retainsAnotherClient: true,
      },
      {
        afterApp: "export default function App() { return <main>after</main>; }",
        afterServer: unusedServer,
        retainsAnotherClient: false,
      },
    ];
    for (const { afterApp, afterServer, retainsAnotherClient } of cases) {
      const otherClient = retainsAnotherClient
        ? [
            [
              "app/Other.tsx",
              'import { standaloneHelper } from "./standalone-helper"; export function Other() { return <p>{standaloneHelper("other")}</p>; }',
            ] as [string, string],
          ]
        : [];
      const accepted = await materialFromSource(
        source(
          ["app/App.tsx", beforeApp],
          ...otherClient,
          ["app/ops.server.ts", server],
          ["app/standalone-helper.ts", helper],
        ),
        0,
      );
      const preparer = createColdProjectRevisionPreparer(provider(accepted));
      const recovery = await preparer.recover(
        recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      expect(recovery.kind).toBe("recovered");
      if (recovery.kind !== "recovered") return;
      const priorHelper = recovery.recovered[0]!.facts.derived.files.find(
        (file) => file.path === "app/standalone-helper.ts",
      );

      PARSED_PATHS.length = 0;
      const replacements: Array<readonly [string, string]> = [["app/App.tsx", afterApp]];
      if (afterServer !== server) replacements.push(["app/ops.server.ts", afterServer]);
      const attempt = await preparer.prepare(
        await replaceSourcePathsRequest(accepted, replacements),
        new AbortController().signal,
      );
      expect(attempt.kind).toBe("prepared");
      if (attempt.kind !== "prepared") return;
      const warmParsedPaths = [...PARSED_PATHS];
      const oracle = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: source(
            ["app/App.tsx", afterApp],
            ...otherClient,
            ["app/ops.server.ts", afterServer],
            ["app/standalone-helper.ts", helper],
          ),
          assets: accepted.assets,
          derivationContext: context(),
          changedSourcePaths: replacements.map(([path]) => path),
          changedAssetPaths: [],
        },
        new AbortController().signal,
      );
      const warmHelper = attempt.prepared.facts.derived.files.find(
        (file) => file.path === "app/standalone-helper.ts",
      );
      const coldHelper = oracle.facts.derived.files.find(
        (file) => file.path === "app/standalone-helper.ts",
      );

      expect(warmParsedPaths).not.toContain("app/standalone-helper.ts");
      expect(warmParsedPaths).not.toContain("app/Other.tsx");
      expect(warmHelper?.module.nf).toBe(priorHelper?.module.nf);
      if (retainsAnotherClient) expect(warmHelper).toBe(priorHelper);
      expect(coldHelper?.module.admittedClosures.size).toBe(retainsAnotherClient ? 1 : 0);
      expect([...(warmHelper?.module.admittedClosures ?? [])]).toEqual([
        ...(coldHelper?.module.admittedClosures ?? []),
      ]);
    }
  });

  it("affects a same-file target owner when the resolved declaration changes", async () => {
    const a = (target: "first" | "second") =>
      [
        'import { first, second } from "./b";',
        `export function value(): number { return ${target}(); }`,
      ].join("\n");
    const b = [
      "export function first(): number { return 1; }",
      "export function second(): number { return 2; }",
    ].join("\n");
    const original = source(
      ["app/a.ts", a("first")],
      ["app/b.ts", b],
      ["app/b-consumer.ts", 'import { first } from "./b"; export const consumerValue = first();'],
    );
    const accepted = await materialFromSource(original, 0);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    const recovery = await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(recovery.kind).toBe("recovered");
    if (recovery.kind !== "recovered") return;
    const prior = recovery.recovered[0]!.facts;
    const request = await replaceSourceRequest(accepted, a("second"));
    PARSED_PATHS.length = 0;
    const attempt = await preparer.prepare(request, new AbortController().signal);
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    expect(attempt.prepared.facts.impact).toEqual({
      changedPaths: ["app/a.ts"],
      affectedPaths: ["app/a.ts", "app/b.ts"],
      unchangedPaths: ["app/b-consumer.ts", "public/pixel.png"],
      relevantGaps: [],
    });
    expect(new Set(PARSED_PATHS.filter((path) => path.startsWith("app/")))).toEqual(
      new Set(["app/a.ts"]),
    );
    expect(callEdgesAt(attempt.prepared.facts, "app/a.ts")).toEqual([
      { kind: "direct-call", targetPath: "app/b.ts" },
    ]);
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          ["app/a.ts", a("second")],
          ["app/b.ts", b],
          [
            "app/b-consumer.ts",
            'import { first } from "./b"; export const consumerValue = first();',
          ],
        ),
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: ["app/a.ts"],
        changedAssetPaths: [],
        predecessorFacts: prior,
      },
      new AbortController().signal,
    );
    expect(nativeFactRowsV1(attempt.prepared.facts.derived)).toEqual(
      nativeFactRowsV1(oracle.facts.derived),
    );
    expectSemanticInventoryOracle(attempt, oracle);
  });

  it("changes uniqueness roots on declaration add/remove and admits a name another module exports", async () => {
    const beforeText = "export function value(): number { return 1; }";
    const stableText = "export function stable(): number { return 7; }";
    const userText =
      'import { stable } from "./stable";\nexport function user(): number { return stable(); }';
    const accepted = await materialFromSource(
      source(["app/main.ts", beforeText], ["app/stable.ts", stableText], ["app/user.ts", userText]),
      0,
    );
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    const recovery = await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(recovery.kind).toBe("recovered");
    if (recovery.kind !== "recovered") return;
    const beforeEvidence = retainedSemanticInventoryEvidenceV1(recovery.recovered[0]!.facts)!;
    const addedText = `${beforeText}\nexport function added(): number { return 2; }`;
    const added = await preparer.prepare(
      await replaceSourceRequest(accepted, addedText),
      new AbortController().signal,
    );
    expect(added.kind).toBe("prepared");
    if (added.kind !== "prepared") return;
    const addOracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          ["app/main.ts", addedText],
          ["app/stable.ts", stableText],
          ["app/user.ts", userText],
        ),
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: ["app/main.ts"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expectSemanticInventoryOracle(added, addOracle);
    expect(retainedSemanticInventoryEvidenceV1(added.prepared.facts)!.uniqueness.rootId).not.toBe(
      beforeEvidence.uniqueness.rootId,
    );
    const duplicate = await preparer.prepare(
      await replaceSourceRequest(accepted, "export function stable(): number { return 1; }"),
      new AbortController().signal,
    );
    expect(
      duplicate.kind,
      JSON.stringify((duplicate as { diagnostics?: unknown }).diagnostics),
    ).toBe("prepared");
    if (duplicate.kind !== "prepared") return;
    // `app/main.ts` sorts before `app/stable.ts` and now exports `stable` too: the importer keeps
    // the file it names, and both declarations have their own identity.
    expect(resolvedBindingsV1(duplicate.prepared.facts.derived, "app/user.ts", "stable")).toEqual([
      "app/stable.ts#stable",
    ]);
    expect(callEdgesAt(duplicate.prepared.facts, "app/user.ts")).toEqual([
      { kind: "direct-call", targetPath: "app/stable.ts" },
    ]);
    const duplicateOracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          ["app/main.ts", "export function stable(): number { return 1; }"],
          ["app/stable.ts", stableText],
          ["app/user.ts", userText],
        ),
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: ["app/main.ts"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expectSemanticInventoryOracle(duplicate, duplicateOracle);
    expect(nativeFactRowsV1(duplicate.prepared.facts.derived)).toEqual(
      nativeFactRowsV1(duplicateOracle.facts.derived),
    );
    expect(
      retainedSemanticInventoryEvidenceV1(recovery.recovered[0]!.facts)!.uniqueness.rootId,
    ).toBe(beforeEvidence.uniqueness.rootId);
  });

  it("binds catalog/import provenance and rejects cross-snapshot inventory substitution", async () => {
    const project = source([
      "app/main.ts",
      'import { createSignal } from "solid-js"; export function value(): number { return 1; }',
    ]);
    const first = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: project,
        assets: assets(),
        derivationContext: context(1),
      },
      new AbortController().signal,
    );
    const second = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: project,
        assets: assets(),
        derivationContext: context(2),
      },
      new AbortController().signal,
    );
    const firstEvidence = retainedSemanticInventoryEvidenceV1(first.facts)!;
    const secondEvidence = retainedSemanticInventoryEvidenceV1(second.facts)!;
    expect(firstEvidence.references.rootId).not.toBe(secondEvidence.references.rootId);
    expect(retainedSemanticInventoryEvidenceV1({ ...first.facts })).toBeUndefined();
    expect(firstEvidence.references.root).not.toBe(secondEvidence.references.root);
  });

  it.each(["app/A.ts", "app/aaa.ts", "app/_a.ts"])(
    "inserts and removes %s with canonical path ordering and cold roots",
    async (path) => {
      const original = source(
        ["app/Z.ts", "export const upper = 1;"],
        ["app/z.ts", "export const lower = 2;"],
      );
      const accepted = await materialFromSource(original, 0);
      const preparer = createColdProjectRevisionPreparer(provider(accepted));
      const recovery = await preparer.recover(
        recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      expect(recovery.kind).toBe("recovered");
      if (recovery.kind !== "recovered") return;
      const template = await replaceSourceRequest(accepted, "unused");
      if (template.kind !== "project-source") return;
      const text = "export const added = 3;";
      PARSED_PATHS.length = 0;
      const created = await preparer.prepare(
        {
          ...template,
          change: {
            ...template.change,
            changes: [{ operation: "create-source-unit", path, source: E.encode(text) }],
          },
        } as unknown as PreparationRequest,
        new AbortController().signal,
      );
      expect(created.kind).toBe("prepared");
      if (created.kind !== "prepared") return;
      expect(PARSED_PATHS).not.toContain("app/Z.ts");
      expect(PARSED_PATHS).not.toContain("app/z.ts");
      expect(created.work.parsedSourceUnits).toBe(PARSED_PATHS.length);
      const oracle = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: source(
            ["app/Z.ts", "export const upper = 1;"],
            ["app/z.ts", "export const lower = 2;"],
            [path, text],
          ),
          assets: accepted.assets,
          derivationContext: context(),
          changedSourcePaths: [path],
          changedAssetPaths: [],
        },
        new AbortController().signal,
      );
      expect(created.prepared.facts.projectFactSnapshotId).toBe(oracle.facts.projectFactSnapshotId);
      expectSemanticInventoryOracle(created, oracle);
      expect(created.prepared.facts.normalized).toEqual(oracle.facts.normalized);
      expect(created.prepared.facts.derived.files.map((file) => file.path)).toEqual(
        oracle.facts.derived.files.map((file) => file.path),
      );
      expect(created.work.readSetTreeNodesWritten).toBeGreaterThan(0);
      expect(created.work.reusedFactCount).toBe(
        accepted.source.files.length + accepted.assets.assets.length,
      );
      expect(created.prepared.facts.derived.files.find((file) => file.path === "app/Z.ts")).toBe(
        recovery.recovered[0]!.facts.derived.files[0],
      );
      const snapshotOwnerPaths = (facts: ColdFactSnapshot) => {
        const analysis = projectFactAnalysisSnapshotV1(facts);
        const value = restoredProjectAnalysisPartsV1(
          analysis.projectUnit,
          analysis.projectParts,
        ) as {
          diagnosticOwners: readonly (readonly [string, readonly number[]])[];
        };
        return value.diagnosticOwners.map(([path]) => path);
      };
      expect(snapshotOwnerPaths(created.prepared.facts)).toEqual(
        created.prepared.facts.semanticUnits.map((unit) => unit.path),
      );
      expect(snapshotOwnerPaths(created.prepared.facts)).toContain(path);

      const inserted = await materialFromSource(oracle.facts.source.source, 1, accepted);
      const remover = createColdProjectRevisionPreparer(provider(inserted));
      await remover.recover(
        recoveryBasis(inserted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      const removeTemplate = await replaceSourceRequest(inserted, "unused");
      if (removeTemplate.kind !== "project-source") return;
      PARSED_PATHS.length = 0;
      const removed = await remover.prepare(
        {
          ...removeTemplate,
          change: {
            ...removeTemplate.change,
            changes: [
              {
                operation: "remove-source-unit",
                path,
                expectedContentHash: await sourceContentHash(E.encode(text)),
              },
            ],
          },
        } as unknown as PreparationRequest,
        new AbortController().signal,
      );
      expect(removed.kind).toBe("prepared");
      if (removed.kind !== "prepared") return;
      expect(PARSED_PATHS).toEqual([]);
      expect(removed.work.parsedSourceUnits).toBe(0);
      expect(removed.prepared.facts.normalized.revision).toEqual(accepted.normalized.revision);
      expect(snapshotOwnerPaths(removed.prepared.facts)).toEqual(
        removed.prepared.facts.semanticUnits.map((unit) => unit.path),
      );
      expect(snapshotOwnerPaths(removed.prepared.facts)).not.toContain(path);
      const removalOracle = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: original,
          assets: accepted.assets,
          derivationContext: context(),
          changedSourcePaths: [path],
          changedAssetPaths: [],
        },
        new AbortController().signal,
      );
      expect(removed.prepared.facts.roots).toEqual(removalOracle.facts.roots);
      expectSemanticInventoryOracle(removed, removalOracle);
    },
  );

  it.each(["native", "protocol"] as const)(
    "%s isolated edits never touch the complete ProjectSourceUpdate backing view",
    async (lane) => {
      const stable: [string, string][] = Array.from({ length: 8 }, (_, index) => [
        `app/stable${String(index).padStart(2, "0")}.ts`,
        `export function stable${index}(): number { return ${index}; }`,
      ]);
      const beforeText = "export function value(): number { return 1; }";
      const accepted = await materialFromSource(source(["app/main.ts", beforeText], ...stable), 0);
      const nativeBasis = await nativeRecoveryRequest(accepted, accepted, []);
      const preparer = createColdProjectRevisionPreparer(provider(accepted));
      const recovery = await preparer.recover(
        lane === "native"
          ? { kind: "native-reconciliation", request: nativeBasis }
          : recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      expect(recovery.kind).toBe("recovered");
      if (recovery.kind !== "recovered") return;
      const priorBacking = recovery.recovered[0]!.facts.source.source.files;
      const priorInventories = retainedSemanticInventoryEvidenceV1(recovery.recovered[0]!.facts)!;
      for (const [result, afterText] of [
        ["prepared", "export function value(): number { return 2; }"],
        ["refused", "export function value(: number { return 2; }"],
      ] as const) {
        const request =
          lane === "native"
            ? await nativeObservation(
                nativeBasis,
                source(["app/main.ts", afterText], ...stable),
                accepted.assets,
              )
            : await replaceSourceRequest(accepted, afterText);
        resetSourceViewTrace();
        const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, Symbol.iterator)!;
        const iterator = Array.prototype[Symbol.iterator];
        Object.defineProperty(Array.prototype, Symbol.iterator, {
          ...descriptor,
          value: function (this: unknown[]) {
            if (this === priorBacking)
              throw new Error("unrelated accepted source roster was enumerated");
            return Reflect.apply(iterator, this, []);
          },
        });
        SOURCE_VIEW_TRACE.enabled = true;
        let attempt: Awaited<ReturnType<typeof preparer.prepare>>;
        try {
          attempt = await preparer.prepare(request, new AbortController().signal);
        } finally {
          SOURCE_VIEW_TRACE.enabled = false;
          Object.defineProperty(Array.prototype, Symbol.iterator, descriptor);
        }
        expect(attempt.kind).toBe(result);
        expect(SOURCE_VIEW_TRACE.filesReads).toBe(0);
        expect(SOURCE_VIEW_TRACE.backingRows).toEqual([]);
        expectActualSourceViewWork(attempt);
        expect(SOURCE_VIEW_TRACE.projectedRows.every((path) => path === "app/main.ts")).toBe(true);
        if (attempt.kind !== "prepared" || attempt.prepared.occurrenceRequest.kind !== "successor")
          continue;
        expect(
          attempt.prepared.occurrenceRequest.sourceDelta.mutations.map((row) => row.path),
        ).toEqual(["app/main.ts"]);
        const cold = await deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: source(["app/main.ts", afterText], ...stable),
            assets: accepted.assets,
            derivationContext: context(),
            changedSourcePaths: ["app/main.ts"],
            changedAssetPaths: [],
          },
          new AbortController().signal,
        );
        expect(attempt.work.resolution.resolutionFallbacks).toBe(0);
        expect(attempt.prepared.facts.projectFactSnapshotId).toBe(cold.facts.projectFactSnapshotId);
        expect(attempt.prepared.facts.resolutions).toEqual(cold.facts.resolutions);
        expect(attempt.prepared.facts.source.source.files).toEqual(cold.facts.source.source.files);
        expectSemanticInventoryOracle(attempt, cold);
        const nextInventories = retainedSemanticInventoryEvidenceV1(attempt.prepared.facts)!;
        expect(attempt.work.queryUseSiteRowsHashed).toBe(0);
        expect(attempt.work.routerActionUseSiteRowsHashed).toBe(0);
        expect(attempt.work.correspondenceCanonicalRowsEncoded).toBe(0);
        expect(attempt.work.semanticInventories).toMatchObject({
          inventoryOwnerLookups: 7,
          inventoryRowsHashed: 10,
          inventoryPathHashes: 14,
        });
        const priorRoot = priorInventories.references.root;
        const nextRoot = nextInventories.references.root;
        expect(priorRoot?.kind).toBe("branch");
        expect(nextRoot?.kind).toBe("branch");
        if (priorRoot?.kind === "branch" && nextRoot?.kind === "branch") {
          expect(
            nextRoot.children.some(
              (child, index) => child !== undefined && child === priorRoot.children[index],
            ),
          ).toBe(true);
        }
      }
    },
    10_000,
  );

  it("carries structured source-change origin through the production lineage proof seam", async () => {
    const stable = "export function App() { return <main />; }\n";
    const before = `${stable}export function helper(): number { return 1; }`;
    const after = `${stable}export function helper(): number { return 2; }`;
    const accepted = await materialFromSource(source(["app/main.tsx", before]), 0);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    const sourceRequest = await replaceSourceRequest(accepted, after);
    if (sourceRequest.kind !== "project-source") {
      throw new Error("expected project-source request");
    }
    const request = {
      ...sourceRequest,
      change: {
        ...sourceRequest.change,
        originMaps: [
          [
            {
              previous: { modulePath: "app/main.tsx", start: 0, end: stable.length },
              next: { modulePath: "app/main.tsx", start: 0, end: stable.length },
            },
          ],
        ],
      },
    } as PreparationRequest;
    const attempt = await preparer.prepare(request, new AbortController().signal);

    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared" || attempt.prepared.authoredSites === undefined) return;
    expect(attempt.prepared.authoredSites.retainedEvidence.length).toBeGreaterThan(0);
    expect(
      attempt.prepared.authoredSites.retainedEvidence.every((row) => row.kind === "lineage"),
    ).toBe(true);
    const previousReturn = attempt.prepared.authoredSites.previousRoster.rows.find(
      (row) =>
        row.kind === "statement" &&
        row.nfKind === "Return" &&
        row.ref.container.kind === "declaration" &&
        row.ref.container.declaration.modulePath === "app/main.tsx" &&
        row.ref.container.declaration.localName === "App",
    );
    expect(previousReturn).toBeDefined();
    expect(attempt.prepared.authoredSites.correspondence.authoredSites).toContainEqual(
      expect.objectContaining({
        kind: "preserve",
        previous: previousReturn!.ref,
        evidence: expect.objectContaining({ kind: "lineage" }),
      }),
    );
  });

  describe("warm auto-repair", () => {
    const OTHER =
      "// keep this comment\nexport function helper(a: number) {\n    return a+1 // trailing\n}\n";
    const APP =
      'import { createSignal } from "solid-js";\nexport function App() {\n  const [count] = createSignal(0);\n  return <div>{count()}</div>;\n}\n';

    it("edits only the repaired spans and re-derives only the repaired path", async () => {
      const accepted = await materialFromSource(
        source(["app/App.tsx", APP], ["app/other.ts", OTHER]),
        0,
      );
      const preparer = createColdProjectRevisionPreparer(provider(accepted), { autoRepair: true });
      expect(
        (
          await preparer.recover(
            recoveryBasis(accepted),
            "accepted-facts-missing",
            new AbortController().signal,
          )
        ).kind,
      ).toBe("recovered");
      const edited = [
        "export function App() {",
        "  const [count] = createSignal(1); // edited",
        '  return <div className="p-4">{count()}</div>;',
        "}",
        "",
      ].join("\n");
      PARSED_PATHS.length = 0;
      const attempt = await preparer.prepare(
        await replaceSourcePathRequest(accepted, "app/App.tsx", edited),
        new AbortController().signal,
      );
      expect(attempt.kind).toBe("prepared");
      if (attempt.kind !== "prepared" || attempt.prepared.occurrenceRequest.kind !== "successor")
        return;
      expect(attempt.mode).toBe("warm");
      const repaired = `import { createSignal } from "solid-js";\n${edited.replace("className", "class")}`;
      const stored = new Map(
        attempt.prepared.facts.source.source.files.map(
          (file) => [file.path, new TextDecoder().decode(file.bytes)] as const,
        ),
      );
      expect(stored).toEqual(
        new Map([
          ["app/App.tsx", repaired],
          ["app/other.ts", OTHER],
        ]),
      );
      expect(
        attempt.prepared.occurrenceRequest.sourceDelta.mutations.map((row) => [
          row.path,
          row.after?.kind === "module" ? new TextDecoder().decode(row.after.bytes) : null,
        ]),
      ).toEqual([["app/App.tsx", repaired]]);
      expect(attempt.prepared.facts.derived.rewrites).toEqual([]);
      expect(attempt.prepared.facts.impact.changedPaths).toEqual(["app/App.tsx"]);
      expect(attempt.prepared.rewrittenPaths).toEqual(["app/App.tsx"]);
      // Both passes are warm; neither parses the untouched file.
      expect(PARSED_PATHS).toContain("app/App.tsx");
      expect(PARSED_PATHS).not.toContain("app/other.ts");
      expect(attempt.work.parsedSourceUnits).toBe(PARSED_PATHS.length);
      const oracle = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: attempt.prepared.facts.source.source,
          assets: accepted.assets,
          derivationContext: context(),
          changedSourcePaths: ["app/App.tsx"],
          changedAssetPaths: [],
        },
        new AbortController().signal,
      );
      expect(attempt.prepared.facts.projectFactSnapshotId).toBe(oracle.facts.projectFactSnapshotId);
    });

    it("repairs only the paths that need it in a multi-path change", async () => {
      const value = "export const value = 1;\n";
      const accepted = await materialFromSource(
        source(["app/App.tsx", APP], ["app/other.ts", OTHER], ["app/value.ts", value]),
        0,
      );
      const preparer = createColdProjectRevisionPreparer(provider(accepted), { autoRepair: true });
      await preparer.recover(
        recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      const app =
        "export function App() {\n  const [count] = createSignal(2);\n  return <div>{count()}</div>;\n}\n";
      const nextValue = "// the agent's comment\nexport const value = 2;\n";
      PARSED_PATHS.length = 0;
      const attempt = await preparer.prepare(
        await replaceSourcePathsRequest(accepted, [
          ["app/App.tsx", app],
          ["app/value.ts", nextValue],
        ]),
        new AbortController().signal,
      );
      expect(attempt.kind).toBe("prepared");
      if (attempt.kind !== "prepared") return;
      const stored = new Map(
        attempt.prepared.facts.source.source.files.map(
          (file) => [file.path, new TextDecoder().decode(file.bytes)] as const,
        ),
      );
      expect(stored).toEqual(
        new Map([
          ["app/App.tsx", `import { createSignal } from "solid-js";\n${app}`],
          ["app/other.ts", OTHER],
          ["app/value.ts", nextValue],
        ]),
      );
      expect(attempt.prepared.facts.impact.changedPaths).toEqual(["app/App.tsx", "app/value.ts"]);
      // app/value.ts is accepted exactly as submitted.
      expect(attempt.prepared.rewrittenPaths).toEqual(["app/App.tsx"]);
      expect(PARSED_PATHS).not.toContain("app/other.ts");
    });

    it("keeps source-change origin aligned with the repair edits", async () => {
      const stable = "export function App() { return <main />; }\n";
      const badgeBefore = 'export function Badge() { return <b class="a" />; }\n';
      const badgeAfter =
        'export function Badge() { const [n] = createSignal(1); return <b className="a">{n()}</b>; }\n';
      const accepted = await materialFromSource(
        source(["app/main.tsx", `${badgeBefore}${stable}`]),
        0,
      );
      const preparer = createColdProjectRevisionPreparer(provider(accepted), {
        autoRepair: true,
      });
      await preparer.recover(
        recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      const sourceRequest = await replaceSourceRequest(accepted, `${badgeAfter}${stable}`);
      if (sourceRequest.kind !== "project-source")
        throw new Error("expected project-source request");
      const request = {
        ...sourceRequest,
        change: {
          ...sourceRequest.change,
          originMaps: [
            [
              {
                previous: {
                  modulePath: "app/main.tsx",
                  start: badgeBefore.length,
                  end: badgeBefore.length + stable.length,
                },
                next: {
                  modulePath: "app/main.tsx",
                  start: badgeAfter.length,
                  end: badgeAfter.length + stable.length,
                },
              },
            ],
          ],
        },
      } as PreparationRequest;
      const attempt = await preparer.prepare(request, new AbortController().signal);
      expect(attempt.kind).toBe("prepared");
      if (attempt.kind !== "prepared" || attempt.prepared.authoredSites === undefined) return;
      expect(new TextDecoder().decode(attempt.prepared.facts.source.source.files[0]!.bytes)).toBe(
        `import { createSignal } from "solid-js";\n${badgeAfter.replace("className", "class")}${stable}`,
      );
      const previousReturn = attempt.prepared.authoredSites.previousRoster.rows.find(
        (row) =>
          row.kind === "statement" &&
          row.nfKind === "Return" &&
          row.ref.container.kind === "declaration" &&
          row.ref.container.declaration.localName === "App",
      );
      expect(previousReturn).toBeDefined();
      expect(attempt.prepared.authoredSites.correspondence.authoredSites).toContainEqual(
        expect.objectContaining({
          kind: "preserve",
          previous: previousReturn!.ref,
          evidence: expect.objectContaining({ kind: "lineage" }),
        }),
      );
    });

    it("release upgrade re-derives accepted bytes without repairs", async () => {
      const text = 'export function App() { return <div className="kept" />; }\n';
      const accepted = await materialFromSource(
        source(["app/main.tsx", text]),
        0,
        undefined,
        Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
      );
      const upgrade = createProjectReleaseUpgradePreparer(provider(accepted), { autoRepair: true });
      const attempt = await upgrade.prepare(
        {
          kind: "project-upgrade",
          snapshot: {
            revision: 3,
            accepted: accepted.accepted,
            head: accepted.accepted.head,
            derivationContextId: accepted.accepted.derivationAuthority.derivationContextId,
          },
          source: accepted.source,
          assets: accepted.assets,
          derivationContext: context(2),
        } as never,
        new AbortController().signal,
      );
      if (attempt.prepared.occurrenceRequest.kind !== "successor")
        throw new Error("expected successor");
      // Only the upgraded candidate is repaired; the stored alias spans verified.
      expect(
        attempt.prepared.occurrenceRequest.sourceDelta.mutations.map((row) => [
          row.path,
          row.after?.kind === "module" ? new TextDecoder().decode(row.after.bytes) : null,
        ]),
      ).toEqual([["app/main.tsx", text.replace("className", "class")]]);
      upgrade.owner.releasePrepared(attempt.prepared);
    });
  });

  describe("release upgrade declaration pairing", () => {
    const restore = async (
      before: readonly [string, string][],
      after: readonly [string, string][],
    ) => {
      const accepted = await materialFromSource(source(...before), 0);
      const upgrade = createProjectReleaseUpgradePreparer(provider(accepted));
      const attempt = await upgrade.prepare(
        {
          kind: "project-restore",
          snapshot: {
            revision: 3,
            accepted: accepted.accepted,
            head: accepted.accepted.head,
            derivationContextId: accepted.accepted.derivationAuthority.derivationContextId,
          },
          source: source(...after),
          assets: accepted.assets,
          derivationContext: context(2),
        } as never,
        new AbortController().signal,
      );
      upgrade.owner.releasePrepared(attempt.prepared);
      return attempt.prepared.authoredSites!;
    };
    const ref = (modulePath: string, localName: string, componentName?: string) =>
      componentName === undefined
        ? { scope: "module", modulePath, localName }
        : { scope: "component", modulePath, componentName, localName };

    it("pairs a moved declaration, so elements it heads elsewhere keep their sites", async () => {
      const card = "export function Card() { return <section><p>hi</p></section>; }\n";
      const app = (from: string) =>
        `import { Card } from "./${from}";\nexport function App() { return <main><Card /></main>; }\n`;
      const sites = await restore(
        [
          ["app/main.tsx", app("card")],
          ["app/card.tsx", card],
        ],
        [
          ["app/main.tsx", app("cards")],
          ["app/cards.tsx", card],
        ],
      );
      expect(sites.declarations).toContainEqual({
        previous: ref("app/card.tsx", "Card"),
        next: ref("app/cards.tsx", "Card"),
        identity: "equal",
        evidence: "structural",
      });
      const previousRow = (match: (row: AuthoredSiteRosterRow) => boolean) =>
        sites.previousRoster.rows.find(match)!.ref;
      const outcome = (previous: ReturnType<typeof previousRow>) =>
        sites.correspondence.authoredSites.find(
          (row) => row.kind !== "add" && JSON.stringify(row.previous) === JSON.stringify(previous),
        )?.kind;
      // The head resolves through the moved declaration's pair.
      expect(
        outcome(previousRow((row) => row.kind === "element" && row.head.kind === "component")),
      ).toBe("preserve");
      // A row in another module breaks, so the declaration row pairs and its body starts fresh.
      expect(
        outcome(
          previousRow(
            (row) =>
              row.kind === "declaration" &&
              row.declarations.some((decl) => decl.localName === "Card"),
          ),
        ),
      ).toBe("break");
    });

    it("pairs a component-scoped declaration in an edited component", async () => {
      const app = (tail: string) =>
        'import { createSignal } from "solid-js";\n' +
        `export function App() { const [count] = createSignal(0); return <main>{count()}${tail}</main>; }\n`;
      const sites = await restore([["app/main.tsx", app("")]], [["app/main.tsx", app("!")]]);
      expect(sites.declarations).toContainEqual({
        previous: ref("app/main.tsx", "count", "App"),
        next: ref("app/main.tsx", "count", "App"),
        identity: "equal",
        evidence: "exact-content",
      });
      const count = sites.previousRoster.rows.find(
        (row) =>
          row.kind === "declaration" &&
          row.declarations.some((decl) => decl.scope === "component" && decl.localName === "count"),
      )!;
      expect(sites.correspondence.authoredSites).toContainEqual(
        expect.objectContaining({ kind: "preserve", previous: count.ref }),
      );
    });

    it("leaves an ambiguous move and a changed binder list unpaired", async () => {
      const one = "export function one() { return 1; }\n";
      const app = (binders: string) =>
        'import { createSignal } from "solid-js";\n' +
        `export function App() { const [${binders}] = createSignal(0); return <main>{count()}</main>; }\n`;
      const sites = await restore(
        [
          ["app/main.tsx", app("count, setCount")],
          ["app/a.ts", one],
        ],
        [
          ["app/main.tsx", app("count, setCountValue")],
          ["app/b.ts", one],
          ["app/c.ts", one],
        ],
      );
      expect(
        sites.declarations.filter(
          (row) => row.previous.localName === "one" || row.previous.scope === "component",
        ),
      ).toEqual([]);
      expect(sites.declarationCandidates).toEqual([
        { previous: ref("app/a.ts", "one"), next: ref("app/b.ts", "one") },
        { previous: ref("app/a.ts", "one"), next: ref("app/c.ts", "one") },
      ]);
    });
  });

  describe("warm auto-reprint", () => {
    const APP =
      'import { createSignal } from "solid-js";\nexport function App() {\n  const [count] = createSignal(0);\n  return <div>{count()}</div>;\n}\n';
    const OTHER =
      "// keep this comment\nexport function helper(a: number) {\n    return a+1 // trailing\n}\n";
    const VALUE = "export const value   = 1; // kept\n";
    const files = () =>
      source(["app/App.tsx", APP], ["app/other.ts", OTHER], ["app/value.ts", VALUE]);
    const text = (attempt: { readonly prepared: Pick<ColdPreparedRevision, "facts"> }) =>
      new Map(
        attempt.prepared.facts.source.source.files.map(
          (file) => [file.path, new TextDecoder().decode(file.bytes)] as const,
        ),
      );

    it("prints only the changed file and re-derives only that path", async () => {
      const accepted = await materialFromSource(files(), 0);
      const preparer = createColdProjectRevisionPreparer(provider(accepted), { autoReprint: true });
      expect(
        (
          await preparer.recover(
            recoveryBasis(accepted),
            "accepted-facts-missing",
            new AbortController().signal,
          )
        ).kind,
      ).toBe("recovered");
      const edited = [
        "// kept by canonical print",
        "export function App() {",
        "  const [count] = createSignal(1);",
        '  return <div   className="p-4">{count()}</div>;',
        "}",
        "",
      ].join("\n");
      PARSED_PATHS.length = 0;
      const attempt = await preparer.prepare(
        await replaceSourcePathRequest(accepted, "app/App.tsx", edited),
        new AbortController().signal,
      );
      expect(attempt.kind).toBe("prepared");
      if (attempt.kind !== "prepared") return;
      const stored = text(attempt);
      const printed = stored.get("app/App.tsx")!;
      // Print supplies the import and spells `class`; the comment stays on its statement and
      // layout goes.
      expect(printed).toMatch(/^import \{ createSignal \} from "solid-js";\n/u);
      expect(printed).toContain('<div class="p-4">');
      expect(printed).not.toContain("className");
      expect(printed).toContain("\n// kept by canonical print\nexport function App() {");
      // Untouched files keep their bytes, comments and layout.
      expect(stored.get("app/other.ts")).toBe(OTHER);
      expect(stored.get("app/value.ts")).toBe(VALUE);
      expect(attempt.prepared.rewrittenPaths).toEqual(["app/App.tsx"]);
      expect(attempt.prepared.facts.impact.changedPaths).toEqual(["app/App.tsx"]);
      expect(attempt.prepared.facts.derived.rewrites).toEqual([]);
      // Both passes are warm and visit only the changed path.
      expect(PARSED_PATHS).toContain("app/App.tsx");
      expect(PARSED_PATHS).not.toContain("app/other.ts");
      expect(PARSED_PATHS).not.toContain("app/value.ts");
      const oracle = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: attempt.prepared.facts.source.source,
          assets: accepted.assets,
          derivationContext: context(),
          changedSourcePaths: ["app/App.tsx"],
          changedAssetPaths: [],
        },
        new AbortController().signal,
      );
      expect(attempt.prepared.facts.projectFactSnapshotId).toBe(oracle.facts.projectFactSnapshotId);

      // The printed bytes are a print fixed point: submitting them rewrites nothing.
      const again = await preparer.prepare(
        await replaceSourcePathRequest(accepted, "app/App.tsx", printed),
        new AbortController().signal,
      );
      expect(again.kind).toBe("prepared");
      if (again.kind !== "prepared") return;
      expect(again.prepared.rewrittenPaths).toBeUndefined();
      expect(text(again).get("app/App.tsx")).toBe(printed);
      expect(again.prepared.facts.projectFactSnapshotId).toBe(
        attempt.prepared.facts.projectFactSnapshotId,
      );
    });

    it("prints each changed file of a multi-path change and nothing else", async () => {
      const accepted = await materialFromSource(files(), 0);
      const preparer = createColdProjectRevisionPreparer(provider(accepted), { autoReprint: true });
      await preparer.recover(
        recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      const app =
        "export function App() {\n  const [count] = createSignal(2);\n  return <div>{count()}</div>;\n}\n";
      const value = "// the agent's comment\nexport const value   = 2;\n";
      PARSED_PATHS.length = 0;
      const attempt = await preparer.prepare(
        await replaceSourcePathsRequest(accepted, [
          ["app/App.tsx", app],
          ["app/value.ts", value],
        ]),
        new AbortController().signal,
      );
      expect(attempt.kind).toBe("prepared");
      if (attempt.kind !== "prepared") return;
      const stored = text(attempt);
      expect(stored.get("app/other.ts")).toBe(OTHER);
      expect(stored.get("app/value.ts")).toBe("// the agent's comment\nexport const value = 2;\n");
      expect(stored.get("app/App.tsx")).toMatch(/^import \{ createSignal \} from "solid-js";\n/u);
      expect(attempt.prepared.rewrittenPaths).toEqual(["app/App.tsx", "app/value.ts"]);
      expect(attempt.prepared.facts.impact.changedPaths).toEqual(["app/App.tsx", "app/value.ts"]);
      expect(PARSED_PATHS).not.toContain("app/other.ts");
    });

    it("refuses at the position in the agent's text before printing", async () => {
      const accepted = await materialFromSource(files(), 0);
      const preparer = createColdProjectRevisionPreparer(provider(accepted), { autoReprint: true });
      await preparer.recover(
        recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      // Print would add an import line above and respell `className`.
      const lines = [
        "export function App() {",
        "  const [count] = createSignal(0);",
        '  return <div   className="p-4">{count() ||= 2}</div>;',
        "}",
        "",
      ];
      const edited = lines.join("\n");
      const attempt = await preparer.prepare(
        await replaceSourcePathRequest(accepted, "app/App.tsx", edited),
        new AbortController().signal,
      );
      expect(attempt).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_UNSUPPORTED_SOURCE_FORM",
            fault: "user",
            repair: {
              params: {
                candidateFile: "app/App.tsx",
                candidateStart: edited.indexOf("||="),
                candidateLine: 3,
                candidateColumn: lines[2]!.indexOf("||=") + 1,
              },
            },
          },
        ],
      });
    });

    it("keeps an unused project import and its position before CSS", async () => {
      const SETUP = 'import "./s.css";\nexport function init() { return 1; }\n';
      const app =
        'import { init } from "./setup";\nimport "./a.css";\nexport function App() { return <div />; }\n';
      const accepted = await materialFromSource(
        source(
          ["app/App.tsx", app],
          ["app/setup.ts", SETUP],
          ["app/a.css", ".a { color: red; }"],
          ["app/s.css", ".s { color: blue; }"],
        ),
        0,
      );
      const preparer = createColdProjectRevisionPreparer(provider(accepted), { autoReprint: true });
      await preparer.recover(
        recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      // `init` is unused, so it is a type binding; the edit only changes layout, so print rewrites
      // the file.
      const edited =
        'import { init } from "./setup";\nimport "./a.css";\nexport function App() {\n    return <div   />;\n}\n';
      const attempt = await preparer.prepare(
        await replaceSourcePathRequest(accepted, "app/App.tsx", edited),
        new AbortController().signal,
      );
      expect(attempt.kind).toBe("prepared");
      if (attempt.kind !== "prepared") return;
      const printed = text(attempt).get("app/App.tsx")!;
      expect(printed).not.toBe(edited);
      const lines = printed.split("\n");
      expect(lines.indexOf('import { type init } from "./setup";')).toBeGreaterThanOrEqual(0);
      expect(lines.indexOf('import { type init } from "./setup";')).toBeLessThan(
        lines.indexOf('import "./a.css";'),
      );
      expect(attempt.prepared.rewrittenPaths).toEqual(["app/App.tsx"]);
      const acceptedFacts = (
        await deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: accepted.source,
            assets: accepted.assets,
            derivationContext: context(),
          },
          new AbortController().signal,
        )
      ).facts;
      const before = acceptedFacts.semanticUnits.find(
        (unit) => unit.path === "app/App.tsx",
      )!.normalizedLeaf;
      const after = attempt.prepared.facts.semanticUnits.find(
        (unit) => unit.path === "app/App.tsx",
      )!.normalizedLeaf;
      if (before.kind !== "module" || after.kind !== "module")
        throw new Error("expected module leaves");
      // The NF id covers the import statements and their order.
      expect(after.nfId).toBe(before.nfId);
    });

    it("refuses as a system fault when the printed file drops a recorded static import", async () => {
      const app = 'import { init } from "./setup";\nexport function App() { return <div />; }\n';
      const accepted = await materialFromSource(
        source(["app/App.tsx", app], ["app/setup.ts", "export function init() { return 1; }\n"]),
        0,
      );
      const preparer = createColdProjectRevisionPreparer(provider(accepted), { autoReprint: true });
      await preparer.recover(
        recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      // Print does not rescan its text, so this text-only fault reaches the second pass. Dropping
      // the blank line after the import block too leaves a print fixed point: the second pass
      // converges and its reparse lacks the import node, so the internal form changed. `init` is
      // unread, so print writes it as a type binding.
      PRINT_FAULT.drop = 'import { type init } from "./setup";\n';
      try {
        const attempt = await preparer.prepare(
          await replaceSourcePathRequest(
            accepted,
            "app/App.tsx",
            'import { init } from "./setup";\nexport function App() {\n  return <div   />;\n}\n',
          ),
          new AbortController().signal,
        );
        expect(attempt).toMatchObject({
          kind: "refused",
          diagnostics: [
            {
              fault: "system",
              message: expect.stringMatching(
                /auto-reprint of "app\/App\.tsx" changed its internal form$/u,
              ),
            },
          ],
        });
      } finally {
        PRINT_FAULT.drop = null;
      }
    });

    it("prints a journaled repaired path outside the change in the first pass", async () => {
      // The rewrite journal names `app/App.tsx` (a supplied import), which the
      // delta does not replace. Printing it now lets the second pass converge.
      const APP_TEXT = "export function App() {\n  return <div>{helper()}</div>;\n}\n";
      const OTHER_TEXT = "export const other = 1;\n";
      const norm = await normalizeProjectModules(
        [
          { path: "app/App.tsx", source: APP_TEXT },
          { path: "app/X.ts", source: "export function helper() { return 1; }\n" },
          { path: "app/other.ts", source: OTHER_TEXT },
        ],
        { catalogRecords: NO_CATALOG_RECORDS_V1, autoRepair: true },
      );
      expect(norm.rewrites.map((row) => row.path)).toContain("app/App.tsx");
      const delta = {
        mutations: [
          { path: "app/other.ts", after: { kind: "module", bytes: E.encode(OTHER_TEXT) } },
        ],
      };
      const planned = authoringReprintV1(
        delta as never,
        (path) => ["app/App.tsx", "app/X.ts", "app/other.ts"].includes(path),
        (path) => (path === "app/App.tsx" ? E.encode(APP_TEXT) : undefined),
      )(norm);
      expect([...planned.keys()]).toEqual(["app/App.tsx"]);
      expect(planned.get("app/App.tsx")!.text).toMatch(/^import \{ helper \} from "\.\/X";\n/u);
      expect(planned.get("app/App.tsx")!.nfId).toBe(
        norm.files.find((file) => file.path === "app/App.tsx")!.nf.id,
      );
    });

    it("reprints from NF without parsing source", async () => {
      const app = 'import { init } from "./setup";\nexport const value=init();\n';
      const norm = await normalizeProjectModules(
        [
          { path: "app/App.ts", source: app },
          { path: "app/setup.ts", source: "export function init() { return 1; }\n" },
        ],
        { catalogRecords: NO_CATALOG_RECORDS_V1, autoRepair: false },
      );
      const delta = {
        mutations: [{ path: "app/App.ts", after: { kind: "module", bytes: E.encode(app) } }],
      };
      const reprint = authoringReprintV1(
        delta as never,
        (path) => path === "app/App.ts" || path === "app/setup.ts",
        () => undefined,
      );
      PARSED_PATHS.length = 0;
      PREPROCESSED_SOURCES.length = 0;
      SCANNED_SOURCES.length = 0;
      expect(reprint(norm).get("app/App.ts")).toMatchObject({
        text: 'import { init } from "./setup";\n\nexport const value = init();\n',
        nfId: norm.files.find((file) => file.path === "app/App.ts")!.nf.id,
      });
      expect(PARSED_PATHS).toEqual([]);
      expect(PREPROCESSED_SOURCES).toEqual([]);
      expect(SCANNED_SOURCES).toEqual([]);
    });

    it("refuses as a system fault when the printed file changes the internal form", async () => {
      const accepted = await materialFromSource(files(), 0);
      const preparer = createColdProjectRevisionPreparer(provider(accepted), { autoReprint: true });
      await preparer.recover(
        recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      const edited =
        "export function App() {\n  const [count] = createSignal(1);\n  return <div>{count()}</div>;\n}\n";
      PRINT_FAULT.append = "export const injectedByPrint = 1;\n";
      try {
        const attempt = await preparer.prepare(
          await replaceSourcePathRequest(accepted, "app/App.tsx", edited),
          new AbortController().signal,
        );
        expect(attempt).toMatchObject({
          kind: "refused",
          diagnostics: [
            {
              fault: "system",
              message: expect.stringContaining(
                'auto-reprint of "app/App.tsx" changed its internal form',
              ),
            },
          ],
        });
      } finally {
        PRINT_FAULT.append = null;
      }
    });
  });

  it("expands correspondence only to explicit hint endpoints and refuses duplicate targets", async () => {
    const accepted = await materialFromSource(
      source(
        ["app/main.ts", "export function value(): number { return 1; }"],
        ["app/stable.ts", "export function stable(): number { return 7; }"],
      ),
      0,
    );
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    const template = await replaceSourceRequest(
      accepted,
      "export function value(): number { return 2; }",
    );
    if (template.kind !== "project-source") return;
    const previous = {
      kind: "module-declaration",
      path: "app/main.ts",
      declarationKind: "fn",
      name: "value",
    };
    const next = { ...previous, path: "app/stable.ts", name: "stable" };
    const request = {
      ...template,
      change: { ...template.change, correspondence: [{ previous, next, intent: "break" }] },
    } as unknown as PreparationRequest;
    const attempt = await preparer.prepare(request, new AbortController().signal);
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared" || attempt.prepared.correspondence.kind !== "successor") return;
    expect(attempt.prepared.correspondence.value.declarations).toEqual([
      {
        previous: { scope: "module", modulePath: "app/main.ts", localName: "value" },
        next: { scope: "module", modulePath: "app/stable.ts", localName: "stable" },
        identity: "break",
        evidence: "explicit-break",
      },
    ]);
    expect(attempt.prepared.correspondence.value.authoredSites.length).toBeGreaterThan(0);
    expect(attempt.work.correspondenceCanonicalRowsEncoded).toBe(0);
    const refused = await preparer.prepare(
      {
        ...template,
        change: {
          ...template.change,
          correspondence: [
            { previous, next, intent: "break" },
            { previous: next, next, intent: "preserve" },
          ],
        },
      } as unknown as PreparationRequest,
      new AbortController().signal,
    );
    expect(refused.kind).toBe("refused");
    expect(refused.work.correspondenceInventoryUnitsScanned).toBe(1);
    expect(refused.work.semanticInventories.inventoryOwnerLookups).toBe(7);
    expect(refused.work.semanticInventories.inventoryPathHashes).toBe(14);
  });

  it("pairs a component-scoped const through the accepted successor transition", async () => {
    // The forward producer this exercises is the declaration
    // transition a REAL accepted successor runs through, not the verification
    // rederivation. `Editor` holds `const [draft, setDraft] = createSignal("")`
    // and only a JSX attribute inside `Editor` changes. Without the
    // component-scoped rows the certifier has no pair for that statement and
    // emits `remove` plus `add`, which resets the signal on every ordinary edit
    // inside the component that owns it.
    const before = [
      'import { createSignal } from "solid-js";',
      "",
      "export function Editor(props: {}) {",
      '  const [draft, setDraft] = createSignal("");',
      "  return <input value={draft()} onInput={(e) => setDraft(e.target.value)} />;",
      "}",
      "",
      "export function App(props: {}) {",
      "  return <div><Editor /></div>;",
      "}",
      "",
    ].join("\n");
    const accepted = await materialFromSource(source(["app/main.tsx", before]), 0);
    const acceptedText = new TextDecoder().decode(accepted.source.files[0]!.bytes);
    const nextText = acceptedText.replace("<input value=", '<input placeholder="Todo" value=');
    expect(nextText).not.toBe(acceptedText);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    expect(
      (
        await preparer.recover(
          recoveryBasis(accepted),
          "accepted-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");
    const attempt = await preparer.prepare(
      await replaceSourceRequest(accepted, nextText),
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared" || attempt.prepared.correspondence.kind !== "successor") return;
    const componentRef = (localName: string) => ({
      scope: "component",
      modulePath: "app/main.tsx",
      componentName: "Editor",
      localName,
    });
    const produced = attempt.prepared.correspondence.value.declarations;
    // Every produced row is a direct correspondence carrying evidence; the
    // length check keeps the narrowing from hiding a row.
    const declarations = produced.filter(
      (row): row is DeclarationCorrespondence => "evidence" in row,
    );
    expect(declarations).toHaveLength(produced.length);
    expect(declarations.filter((row) => row.previous.scope === "component")).toEqual([
      {
        previous: componentRef("draft"),
        next: componentRef("draft"),
        identity: "equal",
        evidence: "exact-content",
      },
      {
        previous: componentRef("setDraft"),
        next: componentRef("setDraft"),
        identity: "equal",
        evidence: "exact-content",
      },
    ]);
    // The enclosing component breaks by the name contract, and the
    // `const` under it stays a pair, so the signal is still continuous.
    expect(declarations).toContainEqual({
      previous: { scope: "module", modulePath: "app/main.tsx", localName: "Editor" },
      next: { scope: "module", modulePath: "app/main.tsx", localName: "Editor" },
      identity: "break",
      evidence: "name-contract",
    });

    // The certified row for the `const` statement itself: one pair naming both
    // bindings, never a remove plus an add.
    const componentRosterRow = (roster: { readonly rows: readonly AuthoredSiteRosterRow[] }) =>
      roster.rows.find(
        (row) =>
          row.kind === "declaration" &&
          row.declarations.some((value) => value.scope === "component"),
      )!;
    const transition = attempt.prepared.authoredSites;
    expect(transition).toBeDefined();
    if (transition === undefined) return;
    const previousRow = componentRosterRow(transition.previousRoster);
    const nextRow = componentRosterRow(transition.nextRoster);
    // Site ids repeat across containers, so a row is addressed by container
    // plus site id, never by site id alone.
    const refKey = (ref: AuthoredSiteRef) =>
      `${
        ref.container.kind === "module"
          ? `m:${ref.container.modulePath}`
          : `d:${ref.container.declaration.modulePath}#${ref.container.declaration.localName}`
      }/${ref.siteId}`;
    const authoredSites = attempt.prepared.correspondence.value.authoredSites;
    expect(
      authoredSites.filter(
        (row) =>
          ("previous" in row && refKey(row.previous) === refKey(previousRow.ref)) ||
          ("next" in row && refKey(row.next) === refKey(nextRow.ref)),
      ),
    ).toEqual([
      {
        // The unchanged `const` preserves: its enclosing `Editor` breaks by the name contract,
        // which stays continuous for everything inside it.
        kind: "preserve",
        previous: previousRow.ref,
        next: nextRow.ref,
        evidence: {
          kind: "declaration",
          pairs: [
            { previous: componentRef("draft"), next: componentRef("draft") },
            { previous: componentRef("setDraft"), next: componentRef("setDraft") },
          ],
        },
      },
    ]);
  });

  it("pairs an unchanged class exact-content and an edited class name-contract", async () => {
    const before = [
      "export class Counter {",
      "  private value = 0;",
      "  increment() {",
      "    this.value++;",
      "    return this.value;",
      "  }",
      "}",
      "",
      "export class Store {",
      '  static readonly kind = "store";',
      "}",
      "",
    ].join("\n");
    const accepted = await materialFromSource(source(["app/model.ts", before]), 0);
    const acceptedText = new TextDecoder().decode(accepted.source.files[0]!.bytes);
    const nextText = acceptedText.replace('"store"', '"shop"');
    expect(nextText).not.toBe(acceptedText);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    expect(
      (
        await preparer.recover(
          recoveryBasis(accepted),
          "accepted-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");
    const attempt = await preparer.prepare(
      await replaceSourceRequest(accepted, nextText),
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared" || attempt.prepared.correspondence.kind !== "successor") return;
    const ref = (localName: string) => ({ scope: "module", modulePath: "app/model.ts", localName });
    // Rows come in declaration-inventory order.
    const { declarations } = attempt.prepared.correspondence.value;
    expect(declarations).toHaveLength(2);
    expect(declarations).toEqual(
      expect.arrayContaining([
        {
          previous: ref("Counter"),
          next: ref("Counter"),
          identity: "equal",
          evidence: "exact-content",
        },
        {
          previous: ref("Store"),
          next: ref("Store"),
          identity: "break",
          evidence: "name-contract",
        },
      ]),
    );
  });

  it("matches cold facts when one source changes its public declarations", async () => {
    const original = source(["app/main.ts", "export function value(): number { return 1; }"]);
    const nextText = [
      "export function value(): number { return 2; }",
      "export function added(): number { return 3; }",
    ].join("\n");
    const prospective = source(["app/main.ts", nextText]);
    const accepted = await materialFromSource(original, 0, undefined, manyAssets());
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    expect(
      (
        await preparer.recover(
          recoveryBasis(accepted),
          "accepted-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");
    const attempt = await preparer.prepare(
      await replaceSourceRequest(accepted, nextText),
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: prospective,
        assets: manyAssets(),
        derivationContext: context(),
        changedSourcePaths: ["app/main.ts"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expect(attempt.prepared.facts.projectFactSnapshotId).toBe(oracle.facts.projectFactSnapshotId);
    expect(attempt.prepared.facts.roots).toEqual(oracle.facts.roots);
    expect("id" in attempt.prepared.facts.derived).toBe(false);
    expect(
      attempt.prepared.facts.derived.files.map((file) => ({
        path: file.path,
        nfId: file.module.nf.id,
        imports: file.imports,
      })),
    ).toEqual(
      oracle.facts.derived.files.map((file) => ({
        path: file.path,
        nfId: file.module.nf.id,
        imports: file.imports,
      })),
    );
    expect(nativeFactRowsV1(attempt.prepared.facts.derived)).toEqual(
      nativeFactRowsV1(oracle.facts.derived),
    );
    expect(attempt.prepared.facts.semanticUnits).toEqual(oracle.facts.semanticUnits);
    expect(attempt.work).toMatchObject({
      changedSourceUnits: 1,
      changedAssetUnits: 0,
      declarationSummaryUnits: 1,
      legacyDerivedUnitsProjected: 1,
      contentProjection: {
        sourceUnitsHashed: 3,
        assetUnitsHashed: 0,
        assetUnitsCanonicalized: 0,
        assetSavedUnitsCopied: 0,
        assetTreeNodesRead: 0,
        assetTreeNodesWritten: 0,
      },
    });
  });

  it.each(["protocol", "native"] as const)(
    "%s re-resolves an importer body change without parsing unrelated units",
    async (lane) => {
      const original = source(
        [
          "app/main.ts",
          'import { stable } from "./stable"; export function value(): number { return stable + 1; }',
        ],
        ["app/stable.ts", "export const stable = 7;"],
        ["app/other.ts", "export function other(): number { return 0; }"],
      );
      const accepted = await materialFromSource(original, 0);
      const nativeBasis = await nativeRecoveryRequest(accepted, accepted, []);
      const preparer = createColdProjectRevisionPreparer(provider(accepted));
      expect(
        (
          await preparer.recover(
            lane === "native"
              ? { kind: "native-reconciliation", request: nativeBasis }
              : recoveryBasis(accepted),
            "accepted-facts-missing",
            new AbortController().signal,
          )
        ).kind,
      ).toBe("recovered");
      const nextText =
        'import { stable } from "./stable"; export function value(): number { return stable + 2; }';
      const template = await replaceSourceRequest(accepted, nextText);
      const request =
        lane === "native"
          ? await nativeObservation(
              nativeBasis,
              source(
                ["app/main.ts", nextText],
                ["app/stable.ts", "export const stable = 7;"],
                ["app/other.ts", "export function other(): number { return 0; }"],
              ),
              accepted.assets,
            )
          : template;
      PARSED_PATHS.length = 0;
      const attempt = await preparer.prepare(request, new AbortController().signal);
      expect(attempt.kind).toBe("prepared");
      if (attempt.kind !== "prepared") return;
      expect(PARSED_PATHS).not.toContain("app/other.ts");
      expect(attempt.work.mode).toBe("warm");
      expect(attempt.work.resolution.resolutionFallbacks).toBe(0);
      const oracle = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: source(
            ["app/main.ts", nextText],
            ["app/stable.ts", "export const stable = 7;"],
            ["app/other.ts", "export function other(): number { return 0; }"],
          ),
          assets: accepted.assets,
          derivationContext: context(),
          changedSourcePaths: ["app/main.ts"],
          changedAssetPaths: [],
        },
        new AbortController().signal,
      );
      expect(attempt.prepared.facts.resolutions).toEqual(oracle.facts.resolutions);
      expect(attempt.prepared.facts.dependencies).toEqual(oracle.facts.dependencies);
    },
  );

  it("validates a supplied declaration move and preserves its identity", async () => {
    const accepted = await material("1", 0);
    const p = provider(accepted);
    const preparer = createColdProjectRevisionPreparer(p);
    await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    const prior = accepted.source.files[0]!;
    const hash = await sourceContentHash(prior.bytes);
    const declaration = {
      kind: "module-declaration" as const,
      path: "app/main.ts",
      declarationKind: "fn" as const,
      name: "value",
    };
    const request = {
      kind: "project-source",
      change: {
        kind: "source-change",
        version: 1,
        basis: {
          revision: 3,
          accepted: {
            acceptedRevisionId: accepted.accepted.acceptedRevisionId,
            acceptedRecordId: accepted.accepted.acceptedRecordId,
          },
          head: accepted.accepted.head,
          derivationContextId: context().id,
        },
        changes: [
          { operation: "remove-source-unit", path: prior.path, expectedContentHash: hash },
          { operation: "create-source-unit", path: "app/moved.ts", source: prior.bytes },
        ],
        correspondence: [
          {
            previous: declaration,
            next: { ...declaration, path: "app/moved.ts" },
            intent: "preserve",
          },
        ],
      },
      derivationContext: context(),
    } as unknown as PreparationRequest;
    const attempt = await preparer.prepare(request, new AbortController().signal);
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared" || attempt.prepared.correspondence.kind !== "successor") return;
    expect(attempt.prepared.correspondence.value.declarations).toContainEqual(
      expect.objectContaining({
        previous: expect.objectContaining({ modulePath: "app/main.ts" }),
        next: expect.objectContaining({ modulePath: "app/moved.ts" }),
        identity: "equal",
        evidence: "structural",
      }),
    );
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(["app/moved.ts", new TextDecoder().decode(prior.bytes)]),
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: ["app/main.ts", "app/moved.ts"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expectSemanticInventoryOracle(attempt, oracle);
  });

  it("refuses a durable root mismatch and does not publish the partial reconstruction", async () => {
    const accepted = await material("1", 0);
    const corrupt = {
      ...accepted,
      normalized: {
        ...accepted.normalized,
        revision: {
          ...accepted.normalized.revision,
          normalizedProjectRevisionId: id("npr2_b3:", 999),
        },
      },
    } as ColdAcceptedMaterial;
    const preparer = createColdProjectRevisionPreparer(provider(accepted, [corrupt]));
    const recovery = await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(recovery.kind).toBe("refused");
    expect(recovery.work.mode).toBe("cold");
    expect(recovery.work.parsedSourceUnits).toBe(1);
    const hash = await sourceContentHash(accepted.source.files[0]!.bytes);
    const attempt = await preparer.prepare(
      {
        kind: "project-source",
        change: {
          kind: "source-change",
          version: 1,
          basis: {
            revision: 3,
            accepted: {
              acceptedRevisionId: accepted.accepted.acceptedRevisionId,
              acceptedRecordId: accepted.accepted.acceptedRecordId,
            },
            head: accepted.accepted.head,
            derivationContextId: context().id,
          },
          changes: [
            {
              operation: "replace-source-unit",
              path: "app/main.ts",
              expectedContentHash: hash,
              source: E.encode("export function value(): number { return 2; }"),
            },
          ],
        },
        derivationContext: context(),
      } as unknown as PreparationRequest,
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("cold-required");
  });

  it("reports completed recovery derivation when the final accepted-head observation fails", async () => {
    const accepted = await material("1", 0);
    let observations = 0;
    const preparer = createColdProjectRevisionPreparer({
      readCatalogRecords: () => new Map(),
      accepted() {
        if (++observations === 2) throw new Error("injected accepted-head observation failure");
        return accepted.accepted;
      },
      async loadAccepted() {
        return { kind: "loaded", material: accepted };
      },
    });
    PARSED_PATHS.length = 0;
    const attempt = await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("refused");
    expect(PARSED_PATHS.length).toBeGreaterThan(0);
    expect(attempt.work.parsedSourceUnits).toBe(PARSED_PATHS.length);
    expect(attempt.work.contentProjection.sourceUnitsHashed).toBe(1);
    const next = await preparer.prepare(
      await replaceSourceRequest(accepted, "export function value(): number { return 2; }"),
      new AbortController().signal,
    );
    expect(next.kind).toBe("cold-required");
  });

  it("never substitutes the same sequence from a different session lineage", async () => {
    const accepted = await material("1", 0);
    const head = { ...accepted.accepted.head, sessionId: "other-session" };
    const acceptedRevisionId = acceptedProjectRevisionIdV2({
      head,
      sourceManifestId: accepted.accepted.sourceManifestId,
      projectAssetManifestId: accepted.accepted.projectAssetManifestId,
      normalizedProjectRevisionId: accepted.accepted.normalizedProjectRevisionId,
    });
    const other = {
      ...accepted,
      accepted: acceptedProjectRevisionV3({
        ...accepted.accepted,
        acceptedRevisionId,
        head,
      }),
    };
    const p: ColdFactProvider = {
      readCatalogRecords: () => new Map(),
      accepted: () => accepted.accepted,
      async loadAccepted() {
        return { kind: "loaded", material: other };
      },
    };
    const attempt = await createColdProjectRevisionPreparer(p).recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("refused");
    expect(attempt.work.parsedSourceUnits).toBe(1);
  });

  it("reconstructs distinct H1 and H2 and applies a native three-way merge", async () => {
    const h1 = await material("1", 0, undefined, "\nexport function other(): number { return 1; }");
    const h2 = await material(
      "2",
      1,
      h1,
      "\nexport function other(): number { return 1; }",
      Object.freeze({
        revision: 1,
        assets: Object.freeze([
          Object.freeze({ path: "public/other.png", bytes: png }),
          Object.freeze({ path: "public/pixel.png", bytes: png }),
        ]),
      }),
    );
    const transition = sourceCompleteAcceptedTransitionV3({
      revision: 3,
      kind: "successor",
      from: endpoint(h1),
      to: endpoint(h2),
      correspondenceId: h2.correspondence!.correspondenceId,
    });
    const workspaceText =
      "export function value(): number { return 1; }\nexport function other(): number { return 3; }";
    const workspaceBytes = E.encode(workspaceText);
    const workspaceHash = await sourceContentHash(workspaceBytes);
    const workspaceAsset = savedProjectAssetV1("public/pixel.png", png);
    const workspaceRef = {
      attachmentId: "attachment",
      bindingIncarnation: 1,
      generation: 2,
      contentId: savedWorkspaceContentIdV2(
        [{ canonicalPath: "app/main.ts", contentHash: workspaceHash }],
        [
          {
            path: workspaceAsset.path,
            contentId: workspaceAsset.contentId,
            byteLength: workspaceAsset.byteLength,
            mimeType: workspaceAsset.mimeType,
          },
        ],
      ),
    };
    const h1Hash = await sourceContentHash(h1.source.files[0]!.bytes);
    const acknowledgedWorkspaceContentId = savedWorkspaceContentIdV2(
      [{ canonicalPath: "app/main.ts", contentHash: h1Hash }],
      [
        {
          path: workspaceAsset.path,
          contentId: workspaceAsset.contentId,
          byteLength: workspaceAsset.byteLength,
          mimeType: workspaceAsset.mimeType,
        },
      ],
    );
    const nativeDraft = {
      kind: "native-reconciliation",
      workspaceRevision: {
        revision: 2,
        ref: workspaceRef,
        watchCursors: [],
        sources: [
          {
            canonicalPath: "app/main.ts",
            contentHash: workspaceHash,
            bytes: workspaceBytes,
            scriptSnapshot: ts.ScriptSnapshot.fromString(workspaceText),
          },
        ],
        assets: [savedProjectAssetV1("public/pixel.png", png)],
      },
      acceptedRevision: h2.accepted,
      candidateKey: {
        workspace: workspaceRef,
        head: h2.accepted.head as never,
        derivationFingerprint: "cold",
      },
      contentAcknowledgement: {
        revision: 2,
        attachmentId: "attachment",
        workspace: {
          ...workspaceRef,
          generation: 1,
          contentId: acknowledgedWorkspaceContentId,
        },
        head: h1.accepted.head,
        sources: [
          {
            canonicalPath: "app/main.ts",
            contentHash: h1Hash,
            blobRef: "source",
          },
        ],
        assets: [
          {
            path: workspaceAsset.path,
            contentId: workspaceAsset.contentId,
            byteLength: workspaceAsset.byteLength,
            mimeType: workspaceAsset.mimeType,
            blobRef: "asset",
          },
        ],
        observationProof: { adapter: "test", cursor: "1" },
      },
      acknowledgedSources: [
        {
          canonicalPath: "app/main.ts",
          contentHash: h1Hash,
          bytes: h1.source.files[0]!.bytes,
        },
      ],
      acknowledgedAssets: [savedProjectAssetV1("public/pixel.png", png)],
      acceptedAuthority: {
        revision: 3,
        cursor: {
          revision: 2,
          attachmentId: "attachment",
          floor: endpoint(h1),
          tail: endpoint(h2),
          generation: 1,
        },
        transitions: [transition],
      },
      sourceObservation: {
        kind: "newer-saved-revision",
        workspace: workspaceRef,
        acknowledgementRevision: {
          ...workspaceRef,
          generation: 1,
          contentId: acknowledgedWorkspaceContentId,
        },
        proof: { adapter: "test", cursor: "2" },
      },
      derivationContext: context(),
    };
    const native = nativeDraft as unknown as NativeReconciliationRequest;
    const preparer = createColdProjectRevisionPreparer(provider(h2, [h1, h2]));
    const recovery = await preparer.recover(
      { kind: "native-reconciliation", request: native },
      "acknowledged-content-facts-missing",
      new AbortController().signal,
    );
    expect(recovery.kind).toBe("recovered");
    expect(recovery.work).toMatchObject({
      mode: "cold",
      coldReason: "acknowledged-content-facts-missing",
      parsedSourceUnits: 2,
    });
    if (recovery.kind === "recovered")
      expect(recovery.recovered.map((row) => row.accepted.head.seq)).toEqual([0, 1]);
    const attempt = await preparer.prepare(native, new AbortController().signal);
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind === "prepared") {
      const text = new TextDecoder().decode(attempt.prepared.facts.source.source.files[0]!.bytes);
      expect(text).toContain("return 2");
      expect(text).toContain("return 3");
      expect(attempt.prepared.facts.assets.saved.map((asset) => asset.path)).toEqual([
        "public/other.png",
        "public/pixel.png",
      ]);
    }
    for (const [workspaceVariant, expected] of [
      [
        `${workspaceText}\nexport function added(): number { return 4; }`,
        ["return 2", "return 3", "return 4"],
      ],
      ["export function value(): number { return 1; }", ["return 2"]],
    ] as const) {
      const bytes = E.encode(workspaceVariant);
      const hash = await sourceContentHash(bytes);
      const ref = {
        ...workspaceRef,
        contentId: savedWorkspaceContentIdV2(
          [{ canonicalPath: "app/main.ts", contentHash: hash }],
          [
            {
              path: workspaceAsset.path,
              contentId: workspaceAsset.contentId,
              byteLength: workspaceAsset.byteLength,
              mimeType: workspaceAsset.mimeType,
            },
          ],
        ),
      };
      const variant = {
        ...nativeDraft,
        workspaceRevision: {
          ...nativeDraft.workspaceRevision,
          ref,
          sources: [
            {
              canonicalPath: "app/main.ts",
              contentHash: hash,
              bytes,
              scriptSnapshot: ts.ScriptSnapshot.fromString(workspaceVariant),
            },
          ],
        },
        candidateKey: { ...nativeDraft.candidateKey, workspace: ref },
        sourceObservation: { ...nativeDraft.sourceObservation, workspace: ref },
      } as unknown as NativeReconciliationRequest;
      const merged = await preparer.prepare(variant, new AbortController().signal);
      expect(merged.kind).toBe("prepared");
      if (merged.kind === "prepared") {
        const mergedText = new TextDecoder().decode(
          merged.prepared.facts.source.source.files[0]!.bytes,
        );
        for (const fragment of expected) expect(mergedText).toContain(fragment);
      }
    }
    const overlapBytes = E.encode(
      "export function value(): number { return 3; }\nexport function other(): number { return 1; }",
    );
    const overlapHash = await sourceContentHash(overlapBytes);
    const overlapRef = {
      ...workspaceRef,
      contentId: savedWorkspaceContentIdV2(
        [{ canonicalPath: "app/main.ts", contentHash: overlapHash }],
        [
          {
            path: workspaceAsset.path,
            contentId: workspaceAsset.contentId,
            byteLength: workspaceAsset.byteLength,
            mimeType: workspaceAsset.mimeType,
          },
        ],
      ),
    };
    const overlap = {
      ...nativeDraft,
      workspaceRevision: {
        ...nativeDraft.workspaceRevision,
        ref: overlapRef,
        sources: [
          {
            canonicalPath: "app/main.ts",
            contentHash: overlapHash,
            bytes: overlapBytes,
            scriptSnapshot: ts.ScriptSnapshot.fromString(new TextDecoder().decode(overlapBytes)),
          },
        ],
      },
      candidateKey: { ...nativeDraft.candidateKey, workspace: overlapRef },
      sourceObservation: {
        ...nativeDraft.sourceObservation,
        workspace: overlapRef,
      },
    } as unknown as NativeReconciliationRequest;
    const held = await preparer.prepare(overlap, new AbortController().signal);
    expect(held.kind).toBe("held");
    if (held.kind === "held") {
      expect(held.repairs[0].choices).toEqual([
        "keep-workspace",
        "accept-session",
        "manual-combination",
      ]);
    }
  });

  it("keeps recovery atomic when H2 loading is held", async () => {
    const h1 = await material("1", 0);
    const h2 = await material("2", 1, h1);
    let calls = 0;
    const p: ColdFactProvider = {
      readCatalogRecords: () => new Map(),
      accepted: () => h2.accepted,
      async loadAccepted(selector) {
        calls += 1;
        if (calls === 2)
          return {
            kind: "held",
            diagnostics: [
              {
                code: "KST_AUTHORING_COORDINATION_FAILED",
                fault: "system",
                message: "durable read held",
                repair: { id: "retry", params: {} },
              },
            ],
          };
        return {
          kind: "loaded",
          material: selector.kind === "transition-endpoint" ? h1 : h2,
        };
      },
    };
    const transition = sourceCompleteAcceptedTransitionV3({
      revision: 3,
      kind: "successor",
      from: endpoint(h1),
      to: endpoint(h2),
      correspondenceId: h2.correspondence!.correspondenceId,
    });
    const request = await nativeRecoveryRequest(h1, h2, [transition]);
    const preparer = createColdProjectRevisionPreparer(p);
    expect(
      (
        await preparer.recover(
          { kind: "native-reconciliation", request },
          "accepted-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("held");
    const acceptedRecovery = await preparer.recover(
      recoveryBasis(h2),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(acceptedRecovery.kind).toBe("recovered");
    expect(calls).toBe(3);
  });

  it("recovers non-adjacent H1/H2 across a validated multi-transition interval", async () => {
    const h0 = await material("0", 0);
    const h1 = await material("1", 1, h0);
    const h2 = await material("2", 2, h1);
    const h3 = await material("3", 3, h2);
    const transitions = [
      sourceCompleteAcceptedTransitionV3({
        revision: 3,
        kind: "successor",
        from: endpoint(h0),
        to: endpoint(h1),
        correspondenceId: h1.correspondence!.correspondenceId,
      }),
      sourceCompleteAcceptedTransitionV3({
        revision: 3,
        kind: "successor",
        from: endpoint(h1),
        to: endpoint(h2),
        correspondenceId: h2.correspondence!.correspondenceId,
      }),
      sourceCompleteAcceptedTransitionV3({
        revision: 3,
        kind: "successor",
        from: endpoint(h2),
        to: endpoint(h3),
        correspondenceId: h3.correspondence!.correspondenceId,
      }),
    ];
    const request = await nativeRecoveryRequest(h0, h3, transitions);
    const validProvider = provider(h3, [h0, h1, h2, h3]);
    const validPreparer = createColdProjectRevisionPreparer(validProvider);
    const attempt = await validPreparer.recover(
      { kind: "native-reconciliation", request },
      "acknowledged-content-facts-missing",
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("recovered");
    if (attempt.kind === "recovered")
      expect(attempt.recovered.map((snapshot) => snapshot.accepted.head.seq)).toEqual([0, 3]);
    expect(validProvider.calls.map((call) => Number(call.split(":", 1)[0]))).toEqual([0, 3]);
    expect(validProvider.authorityCalls.map((call) => Number(call.split(":", 1)[0]))).toEqual([
      1, 2,
    ]);
    for (const corruptIndex of [0, 1]) {
      const corrupted = {
        ...request,
        acceptedAuthority: {
          ...request.acceptedAuthority,
          transitions: request.acceptedAuthority.transitions.map((transition, index) =>
            index === corruptIndex
              ? sourceCompleteAcceptedTransitionV3({
                  revision: 3,
                  kind: transition.kind,
                  from: transition.from,
                  to: transition.to,
                  correspondenceId: id("pci1_b3:", 900 + index),
                })
              : transition,
          ),
        },
      } as unknown as NativeReconciliationRequest;
      expect((await validPreparer.prepare(corrupted, new AbortController().signal)).kind).toBe(
        "refused",
      );
      const corruptProvider = provider(h3, [h0, h1, h2, h3]);
      const preparer = createColdProjectRevisionPreparer(corruptProvider);
      expect(
        (
          await preparer.recover(
            { kind: "native-reconciliation", request: corrupted },
            "acknowledged-content-facts-missing",
            new AbortController().signal,
          )
        ).kind,
      ).toBe("refused");
      expect(corruptProvider.calls).toHaveLength(2);
      expect(corruptProvider.authorityCalls).toHaveLength(2);
      expect((await preparer.prepare(request, new AbortController().signal)).kind).toBe(
        "cold-required",
      );
    }
    // Only the head's context binds: a floor or intermediate admitted under an earlier context
    // (a library swap, dependency change or upgrade since) still recovers.
    for (const foreignIndex of [0, 1]) {
      const loads = [h0, h1, h2, h3];
      loads[foreignIndex] = materialWithContext(loads[foreignIndex]!, context(90 + foreignIndex));
      const preparer = createColdProjectRevisionPreparer(provider(h3, loads));
      expect(
        (
          await preparer.recover(
            { kind: "native-reconciliation", request },
            "acknowledged-content-facts-missing",
            new AbortController().signal,
          )
        ).kind,
      ).toBe("recovered");
    }
  });

  it("reconciles a native save from a floor admitted under an earlier derivation context", async () => {
    // Floor h0 and an agent revision h1 under context A; a library swap h2 keeps h1's source
    // under context B. The folder still holds h0's content with one edit of its own.
    const extra = "\nexport function other(): number { return 1; }";
    const h0 = await material("1", 0, undefined, extra);
    const h1 = await material("2", 1, h0, extra);
    const swapped = context(50);
    const h2 = await materialFromSource(h1.source, 2, h1, h1.assets, false, swapped);
    expect(h2.accepted.derivationAuthority.derivationContextId).not.toBe(
      h0.accepted.derivationAuthority.derivationContextId,
    );
    const transitions = [h1, h2].map((to, index) =>
      sourceCompleteAcceptedTransitionV3({
        revision: 3,
        kind: "successor",
        from: endpoint([h0, h1][index]!),
        to: endpoint(to),
        correspondenceId: to.correspondence!.correspondenceId,
      }),
    );
    const basis = {
      ...(await nativeRecoveryRequest(h0, h2, transitions)),
      derivationContext: swapped,
    } as unknown as NativeReconciliationRequest;
    const request = await nativeObservation(
      basis,
      source([
        "app/main.ts",
        "export function value(): number { return 1; }\nexport function other(): number { return 3; }",
      ]),
      h0.assets,
    );
    const preparer = createColdProjectRevisionPreparer(provider(h2, [h0, h1, h2]));
    const recovered = await preparer.recover(
      { kind: "native-reconciliation", request },
      "acknowledged-content-facts-missing",
      new AbortController().signal,
    );
    expect(recovered.kind).toBe("recovered");
    if (recovered.kind === "recovered") {
      expect(recovered.recovered.map((row) => row.accepted.head.seq)).toEqual([0, 2]);
      // The floor's facts are derived under the head's context, never mixed with context A.
      expect(recovered.recovered.map((row) => row.facts.derivationContextId)).toEqual([
        swapped.id,
        swapped.id,
      ]);
    }
    const prepared = await preparer.prepare(request, new AbortController().signal);
    expect(prepared.kind).toBe("prepared");
    if (prepared.kind !== "prepared") return;
    expect(prepared.prepared.derivationContextId).toBe(swapped.id);
    expect(prepared.prepared.correspondence.kind).toBe("successor");
    const merged = new TextDecoder().decode(prepared.prepared.facts.source.source.files[0]!.bytes);
    expect(merged).toContain("return 2");
    expect(merged).toContain("return 3");

    // The head's own context still binds.
    const foreignHead = {
      ...request,
      derivationContext: context(51),
    } as unknown as NativeReconciliationRequest;
    expect(
      (
        await createColdProjectRevisionPreparer(provider(h2, [h0, h1, h2])).recover(
          { kind: "native-reconciliation", request: foreignHead },
          "acknowledged-content-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("refused");
  });

  it("lands a native save over a retained floor after a context change admitted elsewhere", async () => {
    // Live order: the floor and an agent revision are retained under context A, then a library
    // swap commits h2 under B outside this preparer. The next native save edits the floor content.
    const extra = "\nexport function other(): number { return 1; }";
    const h0 = await material("1", 0, undefined, extra);
    const advancing = advancingProvider(h0);
    let opened = false;
    const preparer = createColdProjectRevisionPreparer({
      ...advancing,
      accepted: () => (opened ? advancing.accepted() : null),
    });
    const opening = await preparer.prepare(
      {
        kind: "project-opening",
        source: h0.source,
        assets: h0.assets,
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    expect(opening.kind).toBe("prepared");
    if (opening.kind !== "prepared") return;
    opened = true;
    preparer.retainAccepted(opening.prepared, h0.accepted);
    const agent = await preparer.prepare(
      await replaceSourceRequest(h0, `export function value(): number { return 2; }${extra}`),
      new AbortController().signal,
    );
    expect(agent.kind).toBe("prepared");
    if (agent.kind !== "prepared") return;
    const h1 = acceptPreparedSuccessor(agent);
    advancing.advance(h1);
    preparer.retainAccepted(agent.prepared, h1.accepted);
    const swapped = context(50);
    const h2 = await materialFromSource(h1.source, 2, h1, h1.assets, false, swapped);
    advancing.advance(h2);

    const transitions = [h1, h2].map((to, index) =>
      sourceCompleteAcceptedTransitionV3({
        revision: 3,
        kind: "successor",
        from: endpoint([h0, h1][index]!),
        to: endpoint(to),
        correspondenceId: to.correspondence!.correspondenceId,
      }),
    );
    const request = await nativeObservation(
      {
        ...(await nativeRecoveryRequest(h0, h2, transitions)),
        derivationContext: swapped,
      } as unknown as NativeReconciliationRequest,
      source([
        "app/main.ts",
        "export function value(): number { return 1; }\nexport function other(): number { return 3; }",
      ]),
      h0.assets,
    );
    // The head was admitted elsewhere, so the join recovers before it prepares again.
    expect(await preparer.prepare(request, new AbortController().signal)).toMatchObject({
      kind: "cold-required",
      reason: "accepted-facts-missing",
    });
    expect(
      (
        await preparer.recover(
          { kind: "native-reconciliation", request },
          "accepted-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");
    const merged = await preparer.prepare(request, new AbortController().signal);
    expect(merged.kind).toBe("prepared");
    if (merged.kind !== "prepared") return;
    expect(merged.prepared.derivationContextId).toBe(swapped.id);
    const text = new TextDecoder().decode(merged.prepared.facts.source.source.files[0]!.bytes);
    expect(text).toContain("return 2");
    expect(text).toContain("return 3");
    const h3 = acceptPreparedSuccessor(merged);
    advancing.advance(h3);
    preparer.retainAccepted(merged.prepared, h3.accepted);

    // The floor entry now holds B facts under its A record. As the head again it is recovered,
    // never prepared from those facts.
    advancing.advance(h0);
    expect(
      await preparer.prepare(
        await nativeObservation(
          await nativeRecoveryRequest(h0, h0, []),
          source(["app/main.ts", `export function value(): number { return 4; }${extra}`]),
          h0.assets,
        ),
        new AbortController().signal,
      ),
    ).toMatchObject({ kind: "cold-required", reason: "accepted-facts-missing" });
  });

  it("refuses a cross-context floor whose material differs from its accepted manifest", async () => {
    const extra = "\nexport function other(): number { return 1; }";
    const h0 = await material("1", 0, undefined, extra);
    const h1 = await material("2", 1, h0, extra);
    const swapped = context(50);
    const h2 = await materialFromSource(h1.source, 2, h1, h1.assets, false, swapped);
    const transitions = [h1, h2].map((to, index) =>
      sourceCompleteAcceptedTransitionV3({
        revision: 3,
        kind: "successor",
        from: endpoint([h0, h1][index]!),
        to: endpoint(to),
        correspondenceId: to.correspondence!.correspondenceId,
      }),
    );
    // The floor record names h0's manifests; its stored material and the acknowledged folder
    // agree with each other on h1's bytes, so only the manifest comparison sees it.
    const tampered = Object.freeze({ ...h0, source: h1.source });
    const request = await nativeObservation(
      {
        ...(await nativeRecoveryRequest(tampered, h2, transitions)),
        derivationContext: swapped,
      } as unknown as NativeReconciliationRequest,
      source([
        "app/main.ts",
        "export function value(): number { return 2; }\nexport function other(): number { return 3; }",
      ]),
      h0.assets,
    );
    expect(
      await createColdProjectRevisionPreparer(provider(h2, [tampered, h1, h2])).recover(
        { kind: "native-reconciliation", request },
        "acknowledged-content-facts-missing",
        new AbortController().signal,
      ),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [{ message: expect.stringContaining("accepted revision 0") }],
    });
  });

  it("keeps native recovery material loads fixed at the retained interval endpoints as H grows", async () => {
    const finalSequence = 16;
    const retained: Awaited<ReturnType<typeof material>>[] = [];
    for (let sequence = 0; sequence <= finalSequence; sequence += 1) {
      retained.push(
        await material(
          String(sequence),
          sequence,
          sequence === 0 ? undefined : retained[sequence - 1],
        ),
      );
    }
    const transitions = retained.slice(1).map((current, index) =>
      sourceCompleteAcceptedTransitionV3({
        revision: 3,
        kind: "successor",
        from: endpoint(retained[index]!),
        to: endpoint(current),
        correspondenceId: current.correspondence!.correspondenceId,
      }),
    );
    const first = retained[0]!;
    const last = retained[finalSequence]!;
    const request = await nativeRecoveryRequest(first, last, transitions);
    const retainedProvider = provider(last, retained);
    const preparer = createColdProjectRevisionPreparer(retainedProvider);

    const recovered = await preparer.recover(
      { kind: "native-reconciliation", request },
      "acknowledged-content-facts-missing",
      new AbortController().signal,
    );
    expect(recovered.kind).toBe("recovered");
    if (recovered.kind === "recovered") {
      expect(recovered.recovered.map(({ accepted }) => accepted.head.seq)).toEqual([
        0,
        finalSequence,
      ]);
    }
    expect(retainedProvider.calls.map((call) => Number(call.split(":", 1)[0]))).toEqual([
      0,
      finalSequence,
    ]);
    expect(retainedProvider.authorityCalls.map((call) => Number(call.split(":", 1)[0]))).toEqual(
      Array.from({ length: finalSequence - 1 }, (_, index) => index + 1),
    );
  });

  it("rechecks exact derivation context when cached interval facts are reused", async () => {
    const h1 = await material("1", 0);
    const h2 = await material("2", 1, h1);
    const transition = sourceCompleteAcceptedTransitionV3({
      revision: 3,
      kind: "successor",
      from: endpoint(h1),
      to: endpoint(h2),
      correspondenceId: h2.correspondence!.correspondenceId,
    });
    const request = await nativeRecoveryRequest(h1, h2, [transition]);
    let current = h2;
    const p: ColdFactProvider = {
      readCatalogRecords: () => new Map(),
      accepted: () => current.accepted,
      async loadAccepted(selector) {
        const head =
          selector.kind === "accepted-revision" ? selector.accepted.head : selector.endpoint.head;
        return {
          kind: "loaded",
          material: head.seq === h1.accepted.head.seq ? h1 : h2,
        };
      },
    };
    const preparer = createColdProjectRevisionPreparer(p);
    expect(
      (
        await preparer.recover(
          { kind: "native-reconciliation", request },
          "acknowledged-content-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");
    const foreignContext = context(101);
    current = materialWithContext(h2, foreignContext);
    const foreignRequest = {
      ...request,
      acceptedRevision: current.accepted,
      derivationContext: foreignContext,
    } as unknown as NativeReconciliationRequest;
    expect((await preparer.prepare(foreignRequest, new AbortController().signal)).kind).toBe(
      "refused",
    );
  });

  it("reports capture and partial acknowledged-audit work on refusal", async () => {
    const h1 = await material("1", 0);
    const h2 = await material("2", 1, h1);
    const transition = sourceCompleteAcceptedTransitionV3({
      revision: 3,
      kind: "successor",
      from: endpoint(h1),
      to: endpoint(h2),
      correspondenceId: h2.correspondence!.correspondenceId,
    });
    const valid = await nativeRecoveryRequest(h1, h2, [transition]);
    const corrupted = Uint8Array.from(valid.acknowledgedSources[0]!.bytes);
    corrupted[corrupted.length - 1] ^= 1;
    const request = {
      ...valid,
      acknowledgedSources: [{ ...valid.acknowledgedSources[0]!, bytes: corrupted }],
    } as unknown as NativeReconciliationRequest;
    const attempt = await createColdProjectRevisionPreparer(provider(h2, [h1, h2])).recover(
      { kind: "native-reconciliation", request },
      "acknowledged-content-facts-missing",
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("refused");
    expect(attempt.work.stableCapture).toEqual({
      sourceUnitsEnumerated: 1,
      assetUnitsEnumerated: 1,
      sourceUnitsCopied: 3,
      assetUnitsCopied: 6,
      sourceUnitsCanonicalized: 1,
      assetUnitsCanonicalized: 1,
      sourceUnitsHashed: 2,
      assetUnitsHashed: 1,
      sourceSortComparisons: 0,
      assetSortComparisons: 0,
      rootSourceUnitsRead: 1,
      rootAssetUnitsRead: 1,
      rootHashes: 1,
      rootAuthorityTransitionsRead: 0,
      contentIndexUnitsRead: 2,
      contentIndexPathHashes: 2,
      contentIndexNodeHashes: 2,
      contentIndexNodesRead: 0,
      contentIndexNodesWritten: 2,
      contentIndexChildSlotsRead: 0,
      contentIndexComparisons: 0,
    });
    expect(attempt.work.acknowledgedBasisAudit).toEqual({
      sourceViewReads: 1,
      sourceViewRowsRead: 1,
      sourceViewIndexReads: 6,
      sourceViewPathComparisons: 0,
      sourceViewSortComparisons: 0,
      identityComparisons: 11,
      sourceUnitsEnumerated: 1,
      assetUnitsEnumerated: 0,
      sourceUnitsCompared: 1,
      assetUnitsCompared: 0,
      sourceUnitsHashed: 1,
    });
  });

  it("compares verified acknowledged source records by bytes without hashing them", async () => {
    const h1 = await material("1", 0);
    const h2 = await material("2", 1, h1);
    const transition = sourceCompleteAcceptedTransitionV3({
      revision: 3,
      kind: "successor",
      from: endpoint(h1),
      to: endpoint(h2),
      correspondenceId: h2.correspondence!.correspondenceId,
    });
    const plain = await nativeRecoveryRequest(h1, h2, [transition]);
    // The binding hands over the capture's canonical records, whose hashes the capture checked.
    const captured = await canonicalSavedWorkspaceRevisionV2(plain.workspaceRevision);
    const verified = {
      ...plain,
      acknowledgedSources: captured.sources,
    } as unknown as NativeReconciliationRequest;
    for (const [request, hashed] of [
      [plain, 1],
      [verified, 0],
    ] as const) {
      const recovery = await createColdProjectRevisionPreparer(provider(h2, [h1, h2])).recover(
        { kind: "native-reconciliation", request },
        "acknowledged-content-facts-missing",
        new AbortController().signal,
      );
      expect(recovery.kind).toBe("recovered");
      expect(recovery.work.acknowledgedBasisAudit).toMatchObject({
        sourceUnitsCompared: 1,
        sourceUnitsHashed: hashed,
      });
    }
  });

  it("rejects foreign correspondence, endpoint, attachment, and observation arms before cache publication", async () => {
    const h1 = await material("1", 0);
    const h2 = await material("2", 1, h1);
    const validTransition = sourceCompleteAcceptedTransitionV3({
      revision: 3,
      kind: "successor",
      from: endpoint(h1),
      to: endpoint(h2),
      correspondenceId: h2.correspondence!.correspondenceId,
    });
    const valid = await nativeRecoveryRequest(h1, h2, [validTransition]);
    const foreignTransition = sourceCompleteAcceptedTransitionV3({
      revision: 3,
      kind: "successor",
      from: endpoint(h1),
      to: endpoint(h2),
      correspondenceId: id("pci1_b3:", 909),
    });
    const cases = [
      {
        ...valid,
        acceptedAuthority: {
          ...valid.acceptedAuthority,
          transitions: [foreignTransition],
        },
      },
      {
        ...valid,
        acceptedAuthority: {
          ...valid.acceptedAuthority,
          cursor: { ...valid.acceptedAuthority.cursor, attachmentId: "foreign" },
        },
      },
      {
        ...valid,
        acceptedAuthority: {
          ...valid.acceptedAuthority,
          cursor: { ...valid.acceptedAuthority.cursor, tail: endpoint(h1) },
        },
      },
      {
        ...valid,
        workspaceRevision: {
          ...valid.workspaceRevision,
          ref: { ...valid.workspaceRevision.ref, generation: 2 },
        },
        candidateKey: {
          ...valid.candidateKey,
          workspace: { ...valid.candidateKey.workspace, generation: 2 },
        },
        sourceObservation: {
          ...valid.sourceObservation,
          workspace: { ...valid.sourceObservation.workspace, generation: 2 },
        },
      },
    ] as unknown as NativeReconciliationRequest[];
    for (const request of cases) {
      const p = provider(h2, [h1, h2]);
      const preparer = createColdProjectRevisionPreparer(p);
      const attempt = await preparer.recover(
        { kind: "native-reconciliation", request },
        "acknowledged-content-facts-missing",
        new AbortController().signal,
      );
      expect(attempt.kind).toBe("refused");
      const successor = await preparer.prepare(request, new AbortController().signal);
      expect(successor.kind).not.toBe("prepared");
      const validAfterFailure = await preparer.prepare(valid, new AbortController().signal);
      expect(validAfterFailure.kind).toBe("cold-required");
    }
  });

  it("admits an export name another module holds without revisiting unrelated modules", async () => {
    const accepted = await materialFromSource(
      source(
        ["app/a.ts", "export function a(): number { return 1; }"],
        ["app/b.ts", "export function b(): number { return 1; }"],
        ["app/c.ts", 'import { b } from "./b";\nexport function c(): number { return b(); }'],
      ),
      0,
      undefined,
      manyAssets(),
    );
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    const recovery = await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(recovery.kind).toBe("recovered");
    if (recovery.kind !== "recovered") return;
    const declarationIdOf = (facts: ColdFactSnapshot, path: string) =>
      facts.derived.files.find((file) => file.path === path)!.module.fnNodes.get("b")!.id;
    const acceptedB = declarationIdOf(recovery.recovered[0]!.facts, "app/b.ts");
    const request = await replaceSourceRequest(
      accepted,
      "export function b(): number { return 2; }",
    );
    PARSED_PATHS.length = 0;
    const attempt = await preparer.prepare(request, new AbortController().signal);
    expect(attempt.kind, JSON.stringify((attempt as { diagnostics?: unknown }).diagnostics)).toBe(
      "prepared",
    );
    if (attempt.kind !== "prepared") return;
    // `app/a.ts` now exports `b` too. The importer of `./b` still calls `app/b.ts#b`, whose
    // declaration is the accepted one; the new `app/a.ts#b` is another declaration.
    expect(resolvedBindingsV1(attempt.prepared.facts.derived, "app/c.ts", "b")).toEqual([
      "app/b.ts#b",
    ]);
    expect(callEdgesAt(attempt.prepared.facts, "app/c.ts")).toEqual([
      { kind: "direct-call", targetPath: "app/b.ts" },
    ]);
    expect(declarationIdOf(attempt.prepared.facts, "app/b.ts")).toBe(acceptedB);
    expect(declarationIdOf(attempt.prepared.facts, "app/a.ts")).not.toBe(acceptedB);
    expect(PARSED_PATHS).not.toContain("app/b.ts");
    expect(PARSED_PATHS).not.toContain("app/c.ts");
    expect(attempt.work.parsedSourceUnits).toBe(1);
    expect(attempt.work.contentProjection.sourceUnitsHashed).toBe(3);
  });

  // A module whose bytes return to an earlier revision's normalizes again.
  it("derives a recovered A to B to A edit as a cold derivation does", async () => {
    const a = await material("1", 0);
    const b = await material("2", 1, a);
    let current = a;
    const p: ColdFactProvider = {
      readCatalogRecords: () => new Map(),
      accepted: () => current.accepted,
      async loadAccepted(selector) {
        const wanted =
          selector.kind === "accepted-revision"
            ? selector.accepted.acceptedRevisionId
            : selector.endpoint.acceptedRevisionId;
        const found = [a, b].find((candidate) => candidate.accepted.acceptedRevisionId === wanted);
        return found === undefined ? { kind: "missing" } : { kind: "loaded", material: found };
      },
    };
    const preparer = createColdProjectRevisionPreparer(p);
    expect(
      (
        await preparer.recover(
          recoveryBasis(a),
          "accepted-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");
    const toB = await preparer.prepare(
      await replaceSourceRequest(a, "export function value(): number { return 2; }"),
      new AbortController().signal,
    );
    expect(toB.kind).toBe("prepared");
    if (toB.kind !== "prepared") return;
    expect(toB.work.parsedSourceUnits).toBe(1);

    current = b;
    expect(
      (
        await preparer.recover(
          recoveryBasis(b),
          "accepted-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");
    const backToA = await preparer.prepare(
      await replaceSourceRequest(b, "export function value(): number { return 1; }"),
      new AbortController().signal,
    );
    expect(backToA.kind).toBe("prepared");
    if (backToA.kind !== "prepared") return;
    expect(backToA.work).toMatchObject({
      mode: "warm",
      changedSourceUnits: 1,
      parsedSourceUnits: 1,
      reusedFactCount: 1,
    });
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: a.source,
        assets: a.assets,
        derivationContext: context(),
        changedSourcePaths: ["app/main.ts"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expect(backToA.prepared.facts.projectFactSnapshotId).toBe(oracle.facts.projectFactSnapshotId);
    expect(backToA.prepared.facts.normalized.revision).toEqual(oracle.facts.normalized.revision);
    expect(backToA.prepared.facts.roots).toEqual(oracle.facts.roots);
    expect(backToA.prepared.facts.semanticUnits).toEqual(oracle.facts.semanticUnits);
  });

  it.each(["source", "asset", "both"] as const)(
    "reconciles only changed %s paths with populated H1/H2/workspace rosters",
    async (edit) => {
      const units = 8;
      const files: [string, string][] = Array.from({ length: units }, (_, index) => [
        `app/unit${String(index).padStart(2, "0")}.ts`,
        `export function value${index}(): number { return 1; }`,
      ]);
      const projectAssets = {
        revision: 1 as const,
        assets: Array.from({ length: units }, (_, index) => ({
          path: `public/unit${String(index).padStart(2, "0")}.png`,
          bytes: png,
        })),
      };
      const h1 = await materialFromSource(source(...files), 0, undefined, projectAssets);
      const acceptedFiles = files.map(([path, text]): [string, string] => [
        path,
        path === `app/unit${String(units - 1).padStart(2, "0")}.ts`
          ? text.replace("return 1", "return 7")
          : text,
      ]);
      const acceptedAssets = {
        ...projectAssets,
        assets: [...projectAssets.assets, { path: "public/session-only.png", bytes: png }],
      };
      const h2 = await materialFromSource(source(...acceptedFiles), 1, h1, acceptedAssets);
      const transition = sourceCompleteAcceptedTransitionV3({
        revision: 3,
        kind: "successor",
        from: endpoint(h1),
        to: endpoint(h2),
        correspondenceId: h2.correspondence!.correspondenceId,
      });
      const basis = await nativeRecoveryRequest(h1, h2, [transition]);
      const preparer = createColdProjectRevisionPreparer(provider(h2, [h1, h2]));
      expect(
        (
          await preparer.recover(
            { kind: "native-reconciliation", request: basis },
            "accepted-facts-missing",
            new AbortController().signal,
          )
        ).kind,
      ).toBe("recovered");
      const sourceChanged = edit !== "asset";
      const assetChanged = edit !== "source";
      const workspaceFiles = files.map(([path, text]): [string, string] => [
        path,
        sourceChanged && path === "app/unit00.ts" ? text.replace("return 1", "return 2") : text,
      ]);
      const changedPng = Uint8Array.from(png);
      changedPng[changedPng.length - 1] ^= 1;
      const workspaceAssets = {
        ...projectAssets,
        assets: projectAssets.assets.map((asset) =>
          assetChanged && asset.path === "public/unit00.png"
            ? { ...asset, bytes: changedPng }
            : asset,
        ),
      };
      const request = await nativeObservation(basis, source(...workspaceFiles), workspaceAssets);
      resetContentIndexTrace();
      const attempt = await preparer.prepare(request, new AbortController().signal);
      expect(attempt.kind).toBe("prepared");
      expectActualNativeIndexWork(attempt, sourceChanged ? 1 : 0);
      expect(new Set(CONTENT_INDEX_TRACE.lookups)).toEqual(
        new Set([
          ...(sourceChanged ? ["app/unit00.ts"] : []),
          ...(assetChanged ? ["public/unit00.png"] : []),
        ]),
      );
      expect(new Set(CONTENT_INDEX_TRACE.changed)).toEqual(new Set(CONTENT_INDEX_TRACE.lookups));
      expect(CONTENT_INDEX_TRACE.bytes).toEqual([
        ...(sourceChanged ? ["app/unit00.ts"] : []),
        ...(assetChanged ? ["public/unit00.png"] : []),
        ...(sourceChanged ? ["app/unit00.ts"] : []),
      ]);
      expect(attempt.work.nativeReconciliation).toMatchObject({
        sourcePathsVisited: sourceChanged ? 1 : 0,
        assetPathsVisited: assetChanged ? 1 : 0,
        sourceMerges: 0,
        sourceMutations: sourceChanged ? 1 : 0,
        assetMutations: assetChanged ? 1 : 0,
      });
      expect(attempt.work.stableCapture).toMatchObject({
        sourceUnitsEnumerated: units,
        assetUnitsEnumerated: units,
      });
      expect(attempt.work.acknowledgedBasisAudit).toMatchObject({
        sourceUnitsEnumerated: units,
        assetUnitsEnumerated: units,
      });
      expect(attempt.work.contentProjection).toMatchObject({
        sourceUnitsEnumerated: sourceChanged ? 1 : 0,
        assetUnitsEnumerated: 0,
        sourceUnitsCompared: sourceChanged ? 1 : 0,
        assetUnitsCompared: 0,
      });
      expect(new Set(PARSED_PATHS.filter((path) => path.startsWith("app/")))).toEqual(
        new Set(sourceChanged ? ["app/unit00.ts"] : []),
      );
      expect(attempt.work.parsedSourceUnits).toBe(PARSED_PATHS.length);
      if (attempt.kind !== "prepared") return;
      const expectedSource = source(
        ...acceptedFiles.map(([path, text]): [string, string] => [
          path,
          sourceChanged && path === "app/unit00.ts" ? text.replace("return 1", "return 2") : text,
        ]),
      );
      const expectedAssets = {
        ...acceptedAssets,
        assets: acceptedAssets.assets.map((asset) =>
          assetChanged && asset.path === "public/unit00.png"
            ? { ...asset, bytes: changedPng }
            : asset,
        ),
      };
      const cold = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: expectedSource,
          assets: expectedAssets,
          derivationContext: context(),
          changedSourcePaths: sourceChanged ? ["app/unit00.ts"] : [],
          changedAssetPaths: assetChanged ? ["public/unit00.png"] : [],
        },
        new AbortController().signal,
      );
      expect(attempt.prepared.facts.projectFactSnapshotId).toBe(cold.facts.projectFactSnapshotId);
    },
  );

  it.each(["source", "asset"] as const)(
    "retains exact partial reconciliation work on a %s conflict",
    async (kind) => {
      const h1 = await material("1", 0, undefined, "", manyAssets());
      const sessionPng = Uint8Array.from(png);
      sessionPng[sessionPng.length - 1] ^= 1;
      const workspacePng = Uint8Array.from(png);
      workspacePng[workspacePng.length - 2] ^= 1;
      const h2 = await material(kind === "source" ? "2" : "1", 1, h1, "", {
        revision: 1,
        assets: manyAssets().assets.map((asset) =>
          asset.path === "public/pixel.png" ? { ...asset, bytes: sessionPng } : asset,
        ),
      });
      const transition = sourceCompleteAcceptedTransitionV3({
        revision: 3,
        kind: "successor",
        from: endpoint(h1),
        to: endpoint(h2),
        correspondenceId: h2.correspondence!.correspondenceId,
      });
      const basis = await nativeRecoveryRequest(h1, h2, [transition]);
      const preparer = createColdProjectRevisionPreparer(provider(h2, [h1, h2]));
      expect(
        (
          await preparer.recover(
            { kind: "native-reconciliation", request: basis },
            "accepted-facts-missing",
            new AbortController().signal,
          )
        ).kind,
      ).toBe("recovered");
      const request = await nativeObservation(
        basis,
        kind === "source"
          ? source(["app/main.ts", "export function value(): number { return 3; }"])
          : h1.source,
        {
          revision: 1,
          assets: manyAssets().assets.map((asset) =>
            asset.path === "public/pixel.png" ? { ...asset, bytes: workspacePng } : asset,
          ),
        },
      );
      resetContentIndexTrace();
      resetSourceViewTrace();
      SOURCE_VIEW_TRACE.enabled = true;
      let held: Awaited<ReturnType<typeof preparer.prepare>>;
      try {
        held = await preparer.prepare(request, new AbortController().signal);
      } finally {
        SOURCE_VIEW_TRACE.enabled = false;
      }
      expect(held.kind).toBe("held");
      expectActualSourceViewWork(held);
      expect(SOURCE_VIEW_TRACE.filesReads).toBe(0);
      expect(SOURCE_VIEW_TRACE.projectedRows).toEqual([]);
      expectActualNativeIndexWork(held);
      expect(held.work.nativeReconciliation).toMatchObject({
        sourcePathsVisited: kind === "source" ? 1 : 0,
        assetPathsVisited: kind === "asset" ? 1 : 0,
        sourceMerges: kind === "source" ? 1 : 0,
        sourceBytesRead: kind === "source" ? 3 : 0,
        assetBytesRead: 0,
        sourceMutations: 0,
        assetMutations: 0,
      });
      expect(held.work.nativeReconciliation.contentIndexNodesRead).toBeGreaterThan(0);
      expect(held.work.nativeReconciliation.mergeLineComparisons).toBe(kind === "source" ? 5 : 0);
      expect(
        CONTENT_INDEX_TRACE.lookups.every(
          (path) => path === (kind === "source" ? "app/main.ts" : "public/pixel.png"),
        ),
      ).toBe(true);
      expect(held.work.parsedSourceUnits).toBe(0);
      expect(held.work.contentProjection.sourceUnitsEnumerated).toBe(0);
      expect(held.work.contentProjection.assetUnitsEnumerated).toBe(0);
    },
  );

  it("requires cross-module proof using scheduled path indexes without parsing unrelated units", async () => {
    const files: [string, string][] = Array.from({ length: 8 }, (_, index) => [
      `app/unit${String(index).padStart(2, "0")}.ts`,
      `export function value${index}(): number { return 1; }`,
    ]);
    files[1] = [
      "app/unit01.ts",
      'import { value0 } from "./unit00"; export function value1(): number { return value0(); }',
    ];
    const accepted = await materialFromSource(source(...files), 0);
    const basis = await nativeRecoveryRequest(accepted, accepted, []);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    await preparer.recover(
      { kind: "native-reconciliation", request: basis },
      "accepted-facts-missing",
      new AbortController().signal,
    );
    const nextFiles = files.map(([path, text], index): [string, string] => [
      path,
      index === 0 ? text.replace("return 1", "return 2") : text,
    ]);
    const request = await nativeObservation(basis, source(...nextFiles), accepted.assets);
    resetContentIndexTrace();
    const attempt = await preparer.prepare(request, new AbortController().signal);
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    expect(attempt.work.nativeReconciliation).toMatchObject({
      sourcePathsVisited: 1,
      sourceMutations: 1,
    });
    expect(attempt.work.contentProjection.assetUnitsEnumerated).toBe(0);
    const parsedProject = [...new Set(PARSED_PATHS)].filter((path) => path.startsWith("app/"));
    expect(
      parsedProject.every((path) => path === "app/unit00.ts" || path === "app/unit01.ts"),
    ).toBe(true);
    expect(parsedProject).not.toContain("app/unit02.ts");
    expect(attempt.work.affectedSourceUnits).toBe(2);
    expect(attempt.work.resolution.resolutionFallbacks).toBe(0);
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(...nextFiles),
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: ["app/unit00.ts"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expect(attempt.prepared.facts.resolutions).toEqual(oracle.facts.resolutions);
    expect(attempt.prepared.facts.dependencies).toEqual(oracle.facts.dependencies);
    expect(attempt.prepared.facts.impact.affectedPaths).toEqual(oracle.facts.impact.affectedPaths);
  });

  it("preserves reconciliation work when the selected source later refuses derivation", async () => {
    const accepted = await materialFromSource(
      source(
        ["app/main.ts", "export function value(): number { return 1; }"],
        ["app/stable.ts", "export function stable(): number { return 7; }"],
      ),
      0,
    );
    const basis = await nativeRecoveryRequest(accepted, accepted, []);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    await preparer.recover(
      { kind: "native-reconciliation", request: basis },
      "accepted-facts-missing",
      new AbortController().signal,
    );
    const request = await nativeObservation(
      basis,
      source(
        ["app/main.ts", "export function value(: number { return 2; }"],
        ["app/stable.ts", "export function stable(): number { return 7; }"],
      ),
      accepted.assets,
    );
    resetContentIndexTrace();
    const refused = await preparer.prepare(request, new AbortController().signal);
    expect(refused.kind).toBe("refused");
    expectActualNativeIndexWork(refused, 1);
    expect(refused.work.nativeReconciliation).toMatchObject({
      sourcePathsVisited: 1,
      sourceMutations: 1,
      sourceBytesRead: 1,
      sourceMerges: 0,
      assetPathsVisited: 0,
    });
    expect(new Set(CONTENT_INDEX_TRACE.lookups)).toEqual(new Set(["app/main.ts"]));
    expect(PARSED_PATHS).not.toContain("app/stable.ts");
    expect(refused.work.parsedSourceUnits).toBe(PARSED_PATHS.length);
  });

  it("omits a merged source delta when workspace hunks are already in H2", async () => {
    const extra =
      "\nexport function spacer(): number { return 5; }\nexport function other(): number { return 1; }";
    const h1 = await material("1", 0, undefined, extra);
    const h2 = await material("2", 1, h1, extra.replace("return 1", "return 3"));
    const transition = sourceCompleteAcceptedTransitionV3({
      revision: 3,
      kind: "successor",
      from: endpoint(h1),
      to: endpoint(h2),
      correspondenceId: h2.correspondence!.correspondenceId,
    });
    const basis = await nativeRecoveryRequest(h1, h2, [transition]);
    const preparer = createColdProjectRevisionPreparer(provider(h2, [h1, h2]));
    await preparer.recover(
      { kind: "native-reconciliation", request: basis },
      "accepted-facts-missing",
      new AbortController().signal,
    );
    const request = await nativeObservation(
      basis,
      source(["app/main.ts", "export function value(): number { return 2; }" + extra]),
      h1.assets,
    );
    resetContentIndexTrace();
    const attempt = await preparer.prepare(request, new AbortController().signal);
    expect(attempt.kind).toBe("prepared");
    expectActualNativeIndexWork(attempt);
    expect(attempt.work.nativeReconciliation).toMatchObject({
      sourceMerges: 1,
      sourceMutations: 0,
    });
    expect(attempt.work.parsedSourceUnits).toBe(0);
    if (attempt.kind === "prepared" && attempt.prepared.occurrenceRequest.kind === "successor") {
      expect(attempt.prepared.occurrenceRequest.sourceDelta.mutations).toEqual([]);
      expect(attempt.prepared.nativeContent).toMatchObject({
        workspace: request.workspaceRevision.ref,
        disposition: "install-required",
      });
    }
  });

  const freshIncarnationGap = async (
    basis: NativeReconciliationRequest,
    accepted: Awaited<ReturnType<typeof material>>,
  ): Promise<NativeReconciliationRequest> => {
    const next = await nativeObservation(basis, accepted.source, accepted.assets, 1);
    const workspace = { ...next.workspaceRevision.ref, bindingIncarnation: 2 };
    return {
      ...next,
      workspaceRevision: {
        ...next.workspaceRevision,
        ref: workspace,
        watchCursors: [{ adapter: "test", cursor: "fresh:2:1" }],
      },
      candidateKey: { ...next.candidateKey, workspace },
      sourceObservation: {
        kind: "observation-gap",
        workspace,
        acknowledgementRevision: basis.contentAcknowledgement.workspace,
        proof: { adapter: "test", cursor: "fresh:2:1" },
      },
    } as unknown as NativeReconciliationRequest;
  };

  it("requires exact explicit recovery before admitting a fresh-incarnation observation gap", async () => {
    const accepted = await material("1", 0);
    const basis = await nativeRecoveryRequest(accepted, accepted, []);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    expect(
      (
        await preparer.recover(
          { kind: "native-reconciliation", request: basis },
          "accepted-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");
    const gap = await freshIncarnationGap(basis, accepted);
    const workspace = gap.workspaceRevision.ref;

    await expect(preparer.prepare(gap, new AbortController().signal)).resolves.toMatchObject({
      kind: "cold-required",
      reason: "observation-gap",
    });
    await expect(
      preparer.recover(
        { kind: "native-reconciliation", request: gap },
        "observation-gap",
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ kind: "recovered" });
    await expect(preparer.prepare(gap, new AbortController().signal)).resolves.toMatchObject({
      kind: "prepared",
      prepared: {
        nativeContent: {
          workspace,
          disposition: "exact-captured",
        },
      },
    });

    const newerWorkspace = { ...workspace, generation: 2 };
    const substituted = {
      ...gap,
      workspaceRevision: {
        ...gap.workspaceRevision,
        ref: newerWorkspace,
        watchCursors: [{ adapter: "test", cursor: "fresh:2:2" }],
      },
      candidateKey: { ...gap.candidateKey, workspace: newerWorkspace },
      sourceObservation: {
        ...gap.sourceObservation,
        workspace: newerWorkspace,
        proof: { adapter: "test", cursor: "fresh:2:2" },
      },
    } as NativeReconciliationRequest;
    await expect(
      preparer.prepare(substituted, new AbortController().signal),
    ).resolves.toMatchObject({
      kind: "cold-required",
      reason: "observation-gap",
    });
  });

  it("reuses recovered facts when an observation gap recovers the same accepted revision", async () => {
    const accepted = await material("1", 0);
    const basis = await nativeRecoveryRequest(accepted, accepted, []);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    const startup = await preparer.recover(
      { kind: "native-reconciliation", request: basis },
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(startup.kind).toBe("recovered");
    if (startup.kind !== "recovered") return;
    const gap = await freshIncarnationGap(basis, accepted);
    resetContentIndexTrace();
    const recovered = await preparer.recover(
      { kind: "native-reconciliation", request: gap },
      "observation-gap",
      new AbortController().signal,
    );
    expect(recovered.kind).toBe("recovered");
    if (recovered.kind !== "recovered") return;
    expect(recovered.recovered[0].facts).toBe(startup.recovered[0].facts);
    expect(PARSED_PATHS).toEqual([]);
    expect(recovered.work.parsedSourceUnits).toBe(0);
    await expect(preparer.prepare(gap, new AbortController().signal)).resolves.toMatchObject({
      kind: "prepared",
      prepared: {
        nativeContent: { workspace: gap.workspaceRevision.ref, disposition: "exact-captured" },
      },
    });
  });

  it("keeps an identical native resave warm without semantic parsing", async () => {
    const accepted = await material("1", 0);
    const basis = await nativeRecoveryRequest(accepted, accepted, []);
    const workspace = {
      ...basis.workspaceRevision.ref,
      generation: basis.workspaceRevision.ref.generation + 1,
    };
    const request = {
      ...basis,
      workspaceRevision: { ...basis.workspaceRevision, ref: workspace },
      candidateKey: { ...basis.candidateKey, workspace },
      sourceObservation: {
        kind: "newer-saved-revision",
        workspace,
        acknowledgementRevision: basis.contentAcknowledgement.workspace,
        proof: { adapter: "test", cursor: "identical-2" },
      },
    } as unknown as NativeReconciliationRequest;
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    const recovery = await preparer.recover(
      { kind: "native-reconciliation", request: basis },
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(recovery.kind).toBe("recovered");
    if (recovery.kind !== "recovered") return;
    const beforeEvidence = retainedSemanticInventoryEvidenceV1(recovery.recovered[0]!.facts)!;
    const owned = await canonicalNativePreparationRequestV1(request);
    // Authoring hands this exact canonical value to preparation; it is not re-owned.
    const reowned: unknown[] = [];
    await expect(
      canonicalNativePreparationRequestV1(
        owned,
        (operation) => reowned.push(operation),
        (operation) => reowned.push(operation),
      ),
    ).resolves.toBe(owned);
    expect(reowned).toEqual([]);
    const expectedEvidence = hashCanonicalId(
      "b3:",
      E.encode(
        `native-evidence\0${JSON.stringify({
          workspace: owned.workspaceRevision.ref,
          acknowledgement: owned.contentAcknowledgement,
          authority: owned.acceptedAuthority,
          observation: owned.sourceObservation,
        })}`,
      ),
    );
    resetContentIndexTrace();
    const stringify = JSON.stringify;
    let evidenceEncodings = 0;
    const serialization = vi.spyOn(JSON, "stringify").mockImplementation((...args) => {
      const value: unknown = args[0];
      if (
        typeof value === "object" &&
        value !== null &&
        "acknowledgement" in value &&
        "authority" in value
      ) {
        evidenceEncodings += 1;
        expect(NATIVE_SERIALIZATION_PHASE.reconciled).toBe(false);
      }
      return Reflect.apply(stringify, JSON, args);
    });
    let attempt: Awaited<ReturnType<typeof preparer.prepare>>;
    try {
      attempt = await preparer.prepare(request, new AbortController().signal);
    } finally {
      serialization.mockRestore();
    }
    expect(evidenceEncodings).toBe(1);
    expectActualNativeIndexWork(attempt);
    expect(attempt.work.acknowledgedInput).toMatchObject({
      rootSourceUnitsRead: 2,
      rootAssetUnitsRead: 2,
      rootHashes: 3,
      rootAuthorityTransitionsRead: 0,
    });
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared" || attempt.prepared.occurrenceRequest.kind !== "successor")
      return;
    expect(attempt.work).toMatchObject({
      mode: "warm",
      changedSourceUnits: 0,
      changedAssetUnits: 0,
      parsedSourceUnits: 0,
      normalizedLeavesWritten: 0,
      resolution: { resolutionLookups: 0, reverseEdgesWritten: 0, resolutionFallbacks: 0 },
      nativeReconciliation: {
        sourcePathsVisited: 0,
        assetPathsVisited: 0,
        sourceLookups: 0,
        assetLookups: 0,
        sourceBytesRead: 0,
        assetBytesRead: 0,
        contentIndexNodesRead: 4,
        contentIndexComparisons: 2,
      },
      contentProjection: {
        sourceUnitsEnumerated: 0,
        assetUnitsEnumerated: 0,
        sourceUnitsCompared: 0,
        assetUnitsCompared: 0,
        sourceUnitsHashed: 0,
        assetUnitsHashed: 0,
      },
    });
    expect(attempt.prepared.occurrenceRequest.sourceDelta.mutations).toEqual([]);
    expect(attempt.prepared.occurrenceRequest.assetDelta.mutations).toEqual([]);
    expect(attempt.prepared.nativeContent).toMatchObject({
      workspace,
      disposition: "exact-captured",
    });
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: accepted.source,
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: [],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expectSemanticInventoryOracle(attempt, oracle);
    expect(attempt.work.semanticInventories).toEqual(emptySemanticInventoryWork());
    expect(attempt.work.queryUseSiteRowsHashed).toBe(0);
    expect(attempt.work.routerActionUseSiteRowsHashed).toBe(0);
    expect(attempt.work.correspondenceCanonicalRowsEncoded).toBe(0);
    const afterEvidence = retainedSemanticInventoryEvidenceV1(attempt.prepared.facts)!;
    for (const family of [
      "correspondenceDeclarations",
      "uniqueness",
      "references",
      "impact",
      "queries",
      "routerActions",
    ] as const) {
      expect(afterEvidence[family].root).toBe(beforeEvidence[family].root);
    }
    expect(
      inventoryOwnerEvidence(afterEvidence.references.root as InventoryEvidenceNode, "app/main.ts")
        ?.provenanceId,
    ).toBe(
      inventoryOwnerEvidence(beforeEvidence.references.root as InventoryEvidenceNode, "app/main.ts")
        ?.provenanceId,
    );
    expect(attempt.prepared.input).toMatchObject({
      kind: "native-reconciliation",
      candidateKeyId: hashCanonicalId("b3:", encodeCandidateKey(request.candidateKey)),
      evidenceId: expectedEvidence,
    });
  });

  it("keeps native observation identity fresh across a combined edit and return to prior bytes", async () => {
    const accepted = await materialFromSource(
      source(
        ["app/main.ts", "export function value(): number { return 1; }"],
        ["app/stable.ts", "export function stable(): number { return 7; }"],
      ),
      0,
      undefined,
      manyAssets(),
    );
    const basis = await nativeRecoveryRequest(accepted, accepted, []);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    const recovery = await preparer.recover(
      { kind: "native-reconciliation", request: basis },
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(recovery.kind).toBe("recovered");
    if (recovery.kind !== "recovered") return;
    const priorFacts = recovery.recovered[0]!.facts;
    const changedBytes = Uint8Array.from(png);
    changedBytes[changedBytes.length - 1] ^= 1;
    const changedAsset = savedProjectAssetV1("public/pixel.png", changedBytes);
    const text = "export function value(): number { return 2; }";
    const changedSource = {
      canonicalPath: "app/main.ts",
      contentHash: await sourceContentHash(E.encode(text)),
      bytes: E.encode(text),
      scriptSnapshot: ts.ScriptSnapshot.fromString(text),
    };
    const candidate = (generation: number, changed: boolean): NativeReconciliationRequest => {
      const sources = basis.workspaceRevision.sources.map((row) =>
        changed && row.canonicalPath === changedSource.canonicalPath ? changedSource : row,
      );
      const assets = basis.workspaceRevision.assets.map((row) =>
        changed && row.path === changedAsset.path ? changedAsset : row,
      );
      const workspace = {
        ...basis.workspaceRevision.ref,
        generation,
        contentId: savedWorkspaceContentIdV2(
          sources.map(({ canonicalPath, contentHash }) => ({ canonicalPath, contentHash })),
          assets.map(({ path, contentId, byteLength, mimeType }) => ({
            path,
            contentId,
            byteLength,
            mimeType,
          })),
        ),
      };
      return {
        ...basis,
        workspaceRevision: { ...basis.workspaceRevision, ref: workspace, sources, assets },
        candidateKey: { ...basis.candidateKey, workspace },
        sourceObservation: {
          kind: "newer-saved-revision",
          workspace,
          acknowledgementRevision: basis.contentAcknowledgement.workspace,
          proof: { adapter: "test", cursor: String(generation) },
        },
      } as unknown as NativeReconciliationRequest;
    };
    const toBRequest = candidate(2, true);
    PARSED_PATHS.length = 0;
    const toB = await preparer.prepare(toBRequest, new AbortController().signal);
    expect(toB.kind).toBe("prepared");
    if (toB.kind !== "prepared" || toB.prepared.occurrenceRequest.kind !== "successor") return;
    expect(PARSED_PATHS).not.toContain("app/stable.ts");
    expect(toB.work.parsedSourceUnits).toBe(PARSED_PATHS.length);
    expect(toB.work.reusedFactCount).toBe(3);
    expect(toB.prepared.occurrenceRequest.sourceDelta.mutations.map((row) => row.path)).toEqual([
      "app/main.ts",
    ]);
    expect(toB.prepared.occurrenceRequest.assetDelta.mutations.map((row) => row.path)).toEqual([
      "public/pixel.png",
    ]);
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          ["app/main.ts", text],
          ["app/stable.ts", "export function stable(): number { return 7; }"],
        ),
        assets: {
          revision: 1,
          assets: accepted.assets.assets.map((asset) =>
            asset.path === changedAsset.path
              ? { path: changedAsset.path, bytes: changedAsset.bytes }
              : asset,
          ),
        },
        derivationContext: context(),
        changedSourcePaths: ["app/main.ts"],
        changedAssetPaths: ["public/pixel.png"],
        predecessorFacts: priorFacts,
      },
      new AbortController().signal,
    );
    expect(toB.prepared.facts.impact.changedPaths).toEqual(["app/main.ts", "public/pixel.png"]);
    expect(toB.prepared.facts.impact.affectedPaths).toEqual(oracle.facts.impact.affectedPaths);
    expect(toB.prepared.facts.projectFactSnapshotId).toBe(oracle.facts.projectFactSnapshotId);
    expect(toB.prepared.facts.normalized).toEqual(oracle.facts.normalized);
    const toARequest = candidate(3, false);
    PARSED_PATHS.length = 0;
    const toA = await preparer.prepare(toARequest, new AbortController().signal);
    expect(toA.kind).toBe("prepared");
    if (toA.kind !== "prepared") return;
    expect(PARSED_PATHS).toEqual([]);
    expect(toA.work.parsedSourceUnits).toBe(0);
    expect(toA.prepared.facts.semanticUnits).toBe(recovery.recovered[0]!.facts.semanticUnits);
    expect(toA.prepared.input).toMatchObject({
      kind: "native-reconciliation",
      candidateKeyId: hashCanonicalId("b3:", encodeCandidateKey(toARequest.candidateKey)),
    });
    expect(toA.prepared.input).not.toEqual(toB.prepared.input);
    expect(toA.prepared.input).not.toMatchObject({
      candidateKeyId: hashCanonicalId("b3:", encodeCandidateKey(basis.candidateKey)),
    });
  });

  it.each(["public/\u{10000}.png", "public/\uE000.png"])(
    "deletes %s using bytewise retained path indexes",
    async (removedPath) => {
      const accepted = await material("1", 0, undefined, "", {
        revision: 1,
        assets: [
          { path: "public/\u{10000}.png", bytes: png },
          { path: "public/\uE000.png", bytes: png },
        ],
      });
      const basis = await nativeRecoveryRequest(accepted, accepted, []);
      const preparer = createColdProjectRevisionPreparer(provider(accepted));
      await preparer.recover(
        { kind: "native-reconciliation", request: basis },
        "accepted-facts-missing",
        new AbortController().signal,
      );
      const remaining = basis.workspaceRevision.assets.filter((row) => row.path !== removedPath);
      const workspace = {
        ...basis.workspaceRevision.ref,
        generation: 2,
        contentId: savedWorkspaceContentIdV2(
          basis.workspaceRevision.sources.map(({ canonicalPath, contentHash }) => ({
            canonicalPath,
            contentHash,
          })),
          remaining.map(({ path, contentId, byteLength, mimeType }) => ({
            path,
            contentId,
            byteLength,
            mimeType,
          })),
        ),
      };
      const request = {
        ...basis,
        workspaceRevision: { ...basis.workspaceRevision, ref: workspace, assets: remaining },
        candidateKey: { ...basis.candidateKey, workspace },
        sourceObservation: {
          kind: "newer-saved-revision",
          workspace,
          acknowledgementRevision: basis.contentAcknowledgement.workspace,
          proof: { adapter: "test", cursor: "2" },
        },
      } as unknown as NativeReconciliationRequest;
      const attempt = await preparer.prepare(request, new AbortController().signal);
      expect(attempt.kind).toBe("prepared");
      if (attempt.kind !== "prepared") return;
      expect(attempt.work.parsedSourceUnits).toBe(0);
      const oracle = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: accepted.source,
          assets: { revision: 1, assets: remaining.map(({ path, bytes }) => ({ path, bytes })) },
          derivationContext: context(),
          changedSourcePaths: [],
          changedAssetPaths: [removedPath],
        },
        new AbortController().signal,
      );
      expect(attempt.prepared.facts.impact).toEqual(oracle.facts.impact);
      expect(attempt.prepared.facts.semanticUnits).toEqual(oracle.facts.semanticUnits);
      expect(attempt.prepared.facts.projectFactSnapshotId).toBe(oracle.facts.projectFactSnapshotId);
    },
  );

  it("derives an asset-only native delta without source parsing", async () => {
    const accepted = await material("1", 0, undefined, "", manyAssets());
    const base = await nativeRecoveryRequest(accepted, accepted, []);
    const changedPng = Uint8Array.from(png);
    changedPng[changedPng.length - 1] ^= 1;
    const changedAsset = savedProjectAssetV1("public/pixel.png", changedPng);
    const sourceRows = base.workspaceRevision.sources.map((row) => ({
      canonicalPath: row.canonicalPath,
      contentHash: row.contentHash,
    }));
    const workspace = {
      ...base.workspaceRevision.ref,
      generation: base.workspaceRevision.ref.generation + 1,
      contentId: savedWorkspaceContentIdV2(
        sourceRows,
        base.workspaceRevision.assets.map((asset) =>
          asset.path === changedAsset.path
            ? {
                path: changedAsset.path,
                contentId: changedAsset.contentId,
                byteLength: changedAsset.byteLength,
                mimeType: changedAsset.mimeType,
              }
            : {
                path: asset.path,
                contentId: asset.contentId,
                byteLength: asset.byteLength,
                mimeType: asset.mimeType,
              },
        ),
      ),
    };
    const request = {
      ...base,
      workspaceRevision: {
        ...base.workspaceRevision,
        ref: workspace,
        assets: base.workspaceRevision.assets.map((asset) =>
          asset.path === changedAsset.path ? changedAsset : asset,
        ),
      },
      candidateKey: { ...base.candidateKey, workspace },
      sourceObservation: {
        kind: "newer-saved-revision",
        workspace,
        acknowledgementRevision: base.contentAcknowledgement.workspace,
        proof: { adapter: "test", cursor: "asset-2" },
      },
    } as unknown as NativeReconciliationRequest;
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    const recovery = await preparer.recover(
      { kind: "native-reconciliation", request },
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(recovery.kind).toBe("recovered");
    if (recovery.kind !== "recovered") return;
    const before = recovery.recovered[0]!.facts;
    const attempt = await preparer.prepare(request, new AbortController().signal);
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared" || attempt.prepared.occurrenceRequest.kind !== "successor")
      return;
    // The successor keeps the predecessor's one source: its canonical record and index leaf are reused.
    expect(attempt.work.stableCapture).toEqual({
      sourceUnitsEnumerated: 1,
      assetUnitsEnumerated: 3,
      sourceUnitsCopied: 1,
      assetUnitsCopied: 18,
      sourceUnitsCanonicalized: 1,
      assetUnitsCanonicalized: 3,
      sourceUnitsHashed: 0,
      assetUnitsHashed: 3,
      sourceSortComparisons: 0,
      assetSortComparisons: 2,
      rootSourceUnitsRead: 1,
      rootAssetUnitsRead: 3,
      rootHashes: 1,
      rootAuthorityTransitionsRead: 0,
      contentIndexUnitsRead: 3,
      contentIndexPathHashes: 3,
      contentIndexNodeHashes: expect.any(Number),
      contentIndexNodesRead: expect.any(Number),
      contentIndexNodesWritten: expect.any(Number),
      contentIndexChildSlotsRead: expect.any(Number),
      contentIndexComparisons: expect.any(Number),
    });
    // Index node counts follow the hashed tree shape; three units stay within a small path.
    const index = attempt.work.stableCapture;
    expect(index.contentIndexNodeHashes).toBeLessThanOrEqual(8);
    expect(index.contentIndexNodesRead).toBeLessThanOrEqual(8);
    expect(index.contentIndexNodesWritten).toBeLessThanOrEqual(8);
    expect(index.contentIndexChildSlotsRead).toBeLessThanOrEqual(8 * 48);
    expect(index.contentIndexComparisons).toBeLessThanOrEqual(8);
    expect(attempt.work.normalizedLeavesRead).toBeLessThanOrEqual(8);
    expect(attempt.work.acknowledgedBasisAudit).toEqual({
      sourceViewReads: 1,
      sourceViewRowsRead: 1,
      sourceViewIndexReads: 6,
      sourceViewPathComparisons: 0,
      sourceViewSortComparisons: 0,
      identityComparisons: 13,
      sourceUnitsEnumerated: 1,
      assetUnitsEnumerated: 3,
      sourceUnitsCompared: 1,
      assetUnitsCompared: 3,
      sourceUnitsHashed: 1,
    });
    expect(attempt.work).toMatchObject({
      changedSourceUnits: 0,
      changedAssetUnits: 1,
      parsedSourceUnits: 0,
      normalizedLeavesRead: expect.any(Number),
      normalizedLeavesWritten: 1,
      declarationSummaryUnits: 0,
      legacyDerivedUnitsProjected: 0,
      correspondenceInventoryUnitsScanned: 2,
      affectedSourceUnits: 0,
      tailwindBuilds: 0,
      tailwindCompilerRebuilds: 0,
      lightningPasses: 0,
      styleEvidenceUnitsRecomputed: 0,
      contentProjection: {
        sourceUnitsEnumerated: 0,
        assetUnitsEnumerated: 0,
        sourceUnitsCompared: 0,
        assetUnitsCompared: 0,
        sourceUnitsHashed: 0,
        assetUnitsHashed: 1,
        assetUnitsCanonicalized: 1,
        assetSavedUnitsCopied: 4,
        sourceTreeNodesRead: 0,
        sourceTreeNodesWritten: 0,
      },
    });
    expect(attempt.work.contentProjection.assetTreeNodesRead).toBeLessThanOrEqual(8);
    expect(attempt.work.contentProjection.assetTreeNodesWritten).toBeLessThanOrEqual(8);
    expect(attempt.work.normalizedTreeNodesRead).toBeLessThanOrEqual(8);
    expect(attempt.work.normalizedTreeNodesWritten).toBeLessThanOrEqual(8);
    for (const path of ["app/main.ts", "public/other.png", "public/third.png"]) {
      expect(attempt.prepared.facts.semanticUnits.find((unit) => unit.path === path)).toBe(
        before.semanticUnits.find((unit) => unit.path === path),
      );
    }
    expect(attempt.prepared.occurrenceRequest.sourceDelta.mutations).toEqual([]);
    expect(attempt.prepared.occurrenceRequest.assetDelta.mutations).toHaveLength(1);
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: accepted.source,
        assets: Object.freeze({
          revision: 1,
          assets: Object.freeze(
            accepted.assets.assets.map((asset) =>
              asset.path === changedAsset.path
                ? Object.freeze({ path: asset.path, bytes: changedPng })
                : asset,
            ),
          ),
        }),
        derivationContext: context(),
        changedSourcePaths: [],
        changedAssetPaths: ["public/pixel.png"],
      },
      new AbortController().signal,
    );
    expect(attempt.prepared.facts.projectFactSnapshotId).toBe(oracle.facts.projectFactSnapshotId);
    expect(attempt.prepared.facts.assets).toEqual(oracle.facts.assets);
    expect(attempt.prepared.facts.normalized).toEqual(oracle.facts.normalized);
    expect(attempt.prepared.facts.semanticUnits).toEqual(oracle.facts.semanticUnits);
  });

  it("reports completed work and publishes nothing when H1/H2 recovery is cancelled", async () => {
    const h1 = await material("1", 0);
    const h2 = await material("2", 1, h1);
    const controller = new AbortController();
    let calls = 0;
    const p: ColdFactProvider = {
      readCatalogRecords: () => new Map(),
      accepted: () => h2.accepted,
      async loadAccepted(selector) {
        calls += 1;
        if (calls === 2) controller.abort();
        return {
          kind: "loaded",
          material: selector.kind === "transition-endpoint" ? h1 : h2,
        };
      },
    };
    const transition = sourceCompleteAcceptedTransitionV3({
      revision: 3,
      kind: "successor",
      from: endpoint(h1),
      to: endpoint(h2),
      correspondenceId: h2.correspondence!.correspondenceId,
    });
    const request = await nativeRecoveryRequest(h1, h2, [transition]);
    const preparer = createColdProjectRevisionPreparer(p);
    const cancelled = await preparer.recover(
      { kind: "native-reconciliation", request },
      "acknowledged-content-facts-missing",
      controller.signal,
    );
    expect(cancelled.kind).toBe("cancelled");
    expect(cancelled.work.parsedSourceUnits).toBe(1);
    expect(
      (
        await preparer.recover(
          recoveryBasis(h2),
          "accepted-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");
    expect(calls).toBe(3);
  });

  it.each(["protocol", "native"] as const)(
    "%s creating a module resolves a prior unresolved import",
    async (lane) => {
      const original = source(
        ["app/main.ts", 'import { value } from "./foo"; export const current = value;'],
        ["app/stable.ts", "export function stable(): number { return 7; }"],
      );
      const accepted = await materialFromSource(original, 0);
      const nativeBasis = await nativeRecoveryRequest(accepted, accepted, []);
      const preparer = createColdProjectRevisionPreparer(provider(accepted));
      await preparer.recover(
        lane === "native"
          ? { kind: "native-reconciliation", request: nativeBasis }
          : recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      const createdText = "export const value = 1;";
      const template = await replaceSourceRequest(accepted, "unused");
      if (template.kind !== "project-source") return;
      const request = await laneRequest(lane, accepted, nativeBasis, template, {
        nativeSource: source(
          ["app/main.ts", 'import { value } from "./foo"; export const current = value;'],
          ["app/stable.ts", "export function stable(): number { return 7; }"],
          ["app/foo.ts", createdText],
        ),
        sourceChanges: [
          {
            operation: "create-source-unit",
            path: "app/foo.ts",
            source: E.encode(createdText),
          },
        ],
      });
      resetContentIndexTrace();
      const attempt = await preparer.prepare(request, new AbortController().signal);
      expect(attempt.kind).toBe("prepared");
      if (attempt.kind !== "prepared") return;
      expect(PARSED_PATHS).toContain("app/foo.ts");
      expect(PARSED_PATHS).not.toContain("app/stable.ts");
      expect(attempt.work.parsedSourceUnits).toBe(PARSED_PATHS.length);
      expect(attempt.work.resolution.resolutionLookups).toBeGreaterThan(0);
      expect(attempt.work.resolution.resolutionFallbacks).toBe(0);
      expect(attempt.prepared.facts.impact.affectedPaths).toContain("app/main.ts");
      expect(attempt.prepared.facts.impact.relevantGaps).not.toContainEqual(
        expect.objectContaining({
          ownerPath: "app/main.ts",
        }),
      );
      const resolved = attempt.prepared.facts.resolutions.find(
        (row) =>
          row.sourcePath === "app/main.ts" &&
          row.specifier === "./foo.ts" &&
          row.imported === "value",
      );
      expect(resolved).toMatchObject({ status: "resolved", targetPath: "app/foo.ts" });
      expect(
        attempt.prepared.facts.diagnostics.filter(
          (row) => row.message.includes("./foo") && resolved?.status !== "resolved",
        ),
      ).toEqual([]);
      const oracle = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: source(
            ["app/main.ts", 'import { value } from "./foo"; export const current = value;'],
            ["app/stable.ts", "export function stable(): number { return 7; }"],
            ["app/foo.ts", createdText],
          ),
          assets: accepted.assets,
          derivationContext: context(),
          changedSourcePaths: ["app/foo.ts"],
          changedAssetPaths: [],
        },
        new AbortController().signal,
      );
      expect(attempt.prepared.facts.resolutions).toEqual(oracle.facts.resolutions);
      expect(attempt.prepared.facts.dependencies).toEqual(oracle.facts.dependencies);
      expect(attempt.prepared.facts.impact.affectedPaths).toEqual(
        oracle.facts.impact.affectedPaths,
      );
    },
  );

  it("invalidates an ImportTypeNode dependent when its public type changes", async () => {
    const main = 'export const value: import("./types").Value = "ok";';
    const original = source(
      ["app/main.ts", main],
      ["app/types.ts", "export type Value = string;"],
      ["app/stable.ts", "export const stable = 7;"],
    );
    const accepted = await materialFromSource(original, 0);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    const template = await replaceSourceRequest(accepted, "unused");
    if (template.kind !== "project-source") return;
    const nextType = "export type Value = number;";
    resetContentIndexTrace();
    const attempt = await preparer.prepare(
      await laneRequest(
        "protocol",
        accepted,
        await nativeRecoveryRequest(accepted, accepted, []),
        template,
        {
          nativeSource: source(
            ["app/main.ts", main],
            ["app/types.ts", nextType],
            ["app/stable.ts", "export const stable = 7;"],
          ),
          sourceChanges: [
            {
              operation: "replace-source-unit",
              path: "app/types.ts",
              expectedContentHash: await sourceContentHash(E.encode("export type Value = string;")),
              source: E.encode(nextType),
            },
          ],
        },
      ),
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    expect(attempt.prepared.facts.resolutions).toContainEqual(
      expect.objectContaining({
        sourcePath: "app/main.ts",
        specifier: "./types.ts",
        imported: null,
        local: null,
        targetPath: "app/types.ts",
      }),
    );
    expect(attempt.prepared.facts.impact.affectedPaths).toEqual(["app/main.ts", "app/types.ts"]);
    expect(PARSED_PATHS).not.toContain("app/stable.ts");
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          ["app/main.ts", main],
          ["app/types.ts", nextType],
          ["app/stable.ts", "export const stable = 7;"],
        ),
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: ["app/types.ts"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expect(attempt.prepared.facts.resolutions).toEqual(oracle.facts.resolutions);
    expect(attempt.prepared.facts.impact.affectedPaths).toEqual(oracle.facts.impact.affectedPaths);
  });

  it.each(["protocol", "native"] as const)(
    "%s invalidates positive dependents on delete and move",
    async (lane) => {
      const importer = 'import { value } from "./foo"; export const current = value;';
      const stable: [string, string] = [
        "app/stable.ts",
        "export function stable(): number { return 7; }",
      ];
      const original = source(
        ["app/main.ts", importer],
        ["app/foo.ts", "export const value = 1;"],
        stable,
      );
      const accepted = await materialFromSource(original, 0);
      const nativeBasis = await nativeRecoveryRequest(accepted, accepted, []);
      const preparer = createColdProjectRevisionPreparer(provider(accepted));
      await preparer.recover(
        lane === "native"
          ? { kind: "native-reconciliation", request: nativeBasis }
          : recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      const template = await replaceSourceRequest(accepted, "unused");
      if (template.kind !== "project-source") return;
      const fooHash = await sourceContentHash(E.encode("export const value = 1;"));
      resetContentIndexTrace();
      const deleted = await preparer.prepare(
        await laneRequest(lane, accepted, nativeBasis, template, {
          nativeSource: source(["app/main.ts", importer], stable),
          sourceChanges: [
            {
              operation: "remove-source-unit",
              path: "app/foo.ts",
              expectedContentHash: fooHash,
            },
          ],
        }),
        new AbortController().signal,
      );
      expect(deleted.kind).toBe("prepared");
      if (deleted.kind !== "prepared") return;
      expect(deleted.work.resolution.resolutionFallbacks).toBe(0);
      expect(deleted.work.parsedSourceUnits).toBe(PARSED_PATHS.length);
      expect(PARSED_PATHS).not.toContain("app/stable.ts");
      expect(
        deleted.prepared.facts.resolutions.find(
          (row) =>
            row.sourcePath === "app/main.ts" &&
            row.specifier === "./foo" &&
            row.imported === "value",
        ),
      ).toMatchObject({ status: "missing", specifier: "./foo" });
      expect(deleted.prepared.facts.impact.affectedPaths).toEqual(["app/foo.ts", "app/main.ts"]);
      expect(deleted.prepared.facts.impact.relevantGaps).toContainEqual(
        expect.objectContaining({
          ownerPath: "app/main.ts",
          axis: "imports",
          mayTargetPaths: expect.arrayContaining(["app/foo.ts"]),
        }),
      );
      const deleteOracle = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: source(["app/main.ts", importer], stable),
          assets: accepted.assets,
          derivationContext: context(),
          changedSourcePaths: ["app/foo.ts"],
          changedAssetPaths: [],
        },
        new AbortController().signal,
      );
      expect(deleted.prepared.facts.resolutions).toEqual(deleteOracle.facts.resolutions);
      expect(deleted.prepared.facts.dependencies).toEqual(deleteOracle.facts.dependencies);

      resetContentIndexTrace();
      const moved = await preparer.prepare(
        await laneRequest(lane, accepted, nativeBasis, template, {
          nativeSource: source(
            ["app/main.ts", importer],
            ["app/foo.tsx", "export const value = 1;"],
            stable,
          ),
          sourceChanges: [
            { operation: "remove-source-unit", path: "app/foo.ts", expectedContentHash: fooHash },
            {
              operation: "create-source-unit",
              path: "app/foo.tsx",
              source: E.encode("export const value = 1;"),
            },
          ],
        }),
        new AbortController().signal,
      );
      expect(moved.kind).toBe("prepared");
      if (moved.kind !== "prepared") return;
      expect(moved.work.resolution.resolutionFallbacks).toBe(0);
      expect(PARSED_PATHS).not.toContain("app/stable.ts");
      expect(moved.work.parsedSourceUnits).toBe(PARSED_PATHS.length);
      expect(
        moved.prepared.facts.resolutions.find(
          (row) =>
            row.sourcePath === "app/main.ts" &&
            row.specifier === "./foo.tsx" &&
            row.imported === "value",
        ),
      ).toMatchObject({ status: "resolved", targetPath: "app/foo.tsx" });
      const moveOracle = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: source(
            ["app/main.ts", importer],
            ["app/foo.tsx", "export const value = 1;"],
            stable,
          ),
          assets: accepted.assets,
          derivationContext: context(),
          changedSourcePaths: ["app/foo.ts", "app/foo.tsx"],
          changedAssetPaths: [],
        },
        new AbortController().signal,
      );
      expect(moved.prepared.facts.resolutions).toEqual(moveOracle.facts.resolutions);
      expect(moved.prepared.facts.dependencies).toEqual(moveOracle.facts.dependencies);
    },
  );

  it.each(["protocol", "native"] as const)(
    "%s adding an installed import updates resolution without a fallback",
    async (lane) => {
      const accepted = await materialFromSource(
        source(
          ["app/main.ts", "export function value(): number { return 1; }"],
          ["app/stable.ts", "export function stable(): number { return 7; }"],
        ),
        0,
      );
      const nativeBasis = await nativeRecoveryRequest(accepted, accepted, []);
      const preparer = createColdProjectRevisionPreparer(provider(accepted));
      await preparer.recover(
        lane === "native"
          ? { kind: "native-reconciliation", request: nativeBasis }
          : recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      const nextText =
        'import { createSignal } from "solid-js"; export function value(): number { return 2; }';
      PARSED_PATHS.length = 0;
      const attempt = await preparer.prepare(
        lane === "native"
          ? await nativeObservation(
              nativeBasis,
              source(
                ["app/main.ts", nextText],
                ["app/stable.ts", "export function stable(): number { return 7; }"],
              ),
              accepted.assets,
            )
          : await replaceSourceRequest(accepted, nextText),
        new AbortController().signal,
      );
      expect(attempt.kind).toBe("prepared");
      if (attempt.kind !== "prepared") return;
      expect(PARSED_PATHS).not.toContain("app/stable.ts");
      expect(attempt.work.resolution.resolutionFallbacks).toBe(0);
      const oracle = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: source(
            ["app/main.ts", nextText],
            ["app/stable.ts", "export function stable(): number { return 7; }"],
          ),
          assets: accepted.assets,
          derivationContext: context(),
          changedSourcePaths: ["app/main.ts"],
          changedAssetPaths: [],
        },
        new AbortController().signal,
      );
      expect(attempt.prepared.facts.resolutions).toEqual(oracle.facts.resolutions);
      expect(attempt.prepared.facts.projectFactSnapshotId).toBe(oracle.facts.projectFactSnapshotId);
      expect(
        attempt.prepared.facts.resolutions.some(
          (row) =>
            row.specifier === "solid-js" &&
            row.domain === "installed-module" &&
            row.status === "resolved",
        ),
      ).toBe(true);
    },
  );

  it.each([
    [
      "protocol",
      "add",
      "import-and-static",
      "export const current = 1;",
      'import { value } from "./foo"; export const current = value;',
    ],
    [
      "protocol",
      "remove",
      "import-and-static",
      'import { value } from "./foo"; export const current = value;',
      "export const current = 1;",
    ],
    [
      "protocol",
      "add",
      "stylesheet",
      "export const current = 1;",
      'import "./theme.css"; export const current = 1;',
    ],
    [
      "protocol",
      "remove",
      "stylesheet",
      'import "./theme.css"; export const current = 1;',
      "export const current = 1;",
    ],
    [
      "native",
      "add",
      "import-and-static",
      "export const current = 1;",
      'import { value } from "./foo"; export const current = value;',
    ],
    [
      "native",
      "remove",
      "import-and-static",
      'import { value } from "./foo"; export const current = value;',
      "export const current = 1;",
    ],
    [
      "native",
      "add",
      "stylesheet",
      "export const current = 1;",
      'import "./theme.css"; export const current = 1;',
    ],
    [
      "native",
      "remove",
      "stylesheet",
      'import "./theme.css"; export const current = 1;',
      "export const current = 1;",
    ],
  ] as const)(
    "%s %s %s query matches the independent cold oracle",
    async (lane, _operation, _queryClass, beforeMain, afterMain) => {
      const foo = "export const value = 1;";
      const css = ".theme { color: red; }";
      const stable = "export const stable = 7;";
      const accepted = await materialFromSource(
        source(
          ["app/main.ts", beforeMain],
          ["app/foo.ts", foo],
          ["app/theme.css", css],
          ["app/stable.ts", stable],
        ),
        0,
      );
      const nativeBasis = await nativeRecoveryRequest(accepted, accepted, []);
      const preparer = createColdProjectRevisionPreparer(provider(accepted));
      await preparer.recover(
        lane === "native"
          ? { kind: "native-reconciliation", request: nativeBasis }
          : recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      const template = await replaceSourceRequest(accepted, "unused");
      if (template.kind !== "project-source") return;
      resetContentIndexTrace();
      const attempt = await preparer.prepare(
        await laneRequest(lane, accepted, nativeBasis, template, {
          nativeSource: source(
            ["app/main.ts", afterMain],
            ["app/foo.ts", foo],
            ["app/theme.css", css],
            ["app/stable.ts", stable],
          ),
          sourceChanges: [
            {
              operation: "replace-source-unit",
              path: "app/main.ts",
              expectedContentHash: await sourceContentHash(E.encode(beforeMain)),
              source: E.encode(afterMain),
            },
          ],
        }),
        new AbortController().signal,
      );
      expect(attempt.kind).toBe("prepared");
      if (attempt.kind !== "prepared") return;
      expect(PARSED_PATHS).not.toContain("app/stable.ts");
      expect(attempt.work.parsedSourceUnits).toBe(PARSED_PATHS.length);
      expect(attempt.work.resolution.resolutionFallbacks).toBe(0);
      const oracle = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: source(
            ["app/main.ts", afterMain],
            ["app/foo.ts", foo],
            ["app/theme.css", css],
            ["app/stable.ts", stable],
          ),
          assets: accepted.assets,
          derivationContext: context(),
          changedSourcePaths: ["app/main.ts"],
          changedAssetPaths: [],
        },
        new AbortController().signal,
      );
      expect(attempt.prepared.facts.resolutions).toEqual(oracle.facts.resolutions);
      expect(attempt.prepared.facts.dependencies).toEqual(oracle.facts.dependencies);
    },
  );

  it("does zero resolution work for an unrelated isolated edit", async () => {
    const accepted = await materialFromSource(
      source(
        ["app/main.ts", "export function value(): number { return 1; }"],
        ["app/stable.ts", "export function stable(): number { return 7; }"],
      ),
      0,
    );
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    resetContentIndexTrace();
    const attempt = await preparer.prepare(
      await replaceSourceRequest(accepted, "export function value(): number { return 2; }"),
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    expect(PARSED_PATHS).not.toContain("app/stable.ts");
    expect(attempt.work.parsedSourceUnits).toBe(PARSED_PATHS.length);
    expect(attempt.work.resolution).toMatchObject({
      resolutionFallbacks: 0,
      candidateDomainWrites: 0,
      reverseEdgesWritten: 0,
      resolutionQueriesWritten: 0,
    });
  });

  it("reuses resolution facts across A to B to A", async () => {
    const withFoo = source(
      ["app/main.ts", 'import { value } from "./foo"; export const current = value;'],
      ["app/foo.ts", "export const value = 1;"],
    );
    const withoutFoo = source([
      "app/main.ts",
      'import { value } from "./foo"; export const current = value;',
    ]);
    const a = await materialFromSource(withFoo, 0);
    const b = await materialFromSource(withoutFoo, 1, a);
    let current = a;
    const p = provider(a, [a, b]);
    const preparer = createColdProjectRevisionPreparer({ ...p, accepted: () => current.accepted });
    const recoveredA = await preparer.recover(
      recoveryBasis(a),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(recoveredA.kind).toBe("recovered");
    if (recoveredA.kind !== "recovered") return;
    const aResolutions = recoveredA.recovered[0]!.facts.resolutions;
    current = b;
    await preparer.recover(
      recoveryBasis(b),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    const template = await replaceSourceRequest(b, "unused");
    if (template.kind !== "project-source") return;
    const restored = await preparer.prepare(
      {
        ...template,
        change: {
          ...template.change,
          changes: [
            {
              operation: "create-source-unit",
              path: "app/foo.ts",
              source: E.encode("export const value = 1;"),
            },
          ],
        },
      } as unknown as PreparationRequest,
      new AbortController().signal,
    );
    expect(restored.kind).toBe("prepared");
    if (restored.kind !== "prepared") return;
    expect(restored.prepared.facts.resolutions).toEqual(aResolutions);
    expect(
      restored.prepared.facts.diagnostics.filter((row) => row.message.includes("./foo")),
    ).toEqual([]);
  });

  it("does not let another snapshot's authentic resolutions supply current diagnostics", async () => {
    const missing = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source([
          "app/main.ts",
          'import { value } from "./foo"; export const current = value;',
        ]),
        assets: { revision: 1, assets: [] },
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    const present = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          ["app/main.ts", 'import { value } from "./foo"; export const current = value;'],
          ["app/foo.ts", "export const value = 1;"],
        ),
        assets: { revision: 1, assets: [] },
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    expect(missing.facts.projectFactSnapshotId).not.toBe(present.facts.projectFactSnapshotId);
    expect(missing.facts.resolutions[0]?.status).toBe("missing");
    expect(present.facts.resolutions.find((row) => row.specifier === "./foo.ts")?.status).toBe(
      "resolved",
    );
    const accepted = await materialFromSource(
      source(["app/main.ts", 'import { value } from "./foo"; export const current = value;']),
      0,
    );
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    const template = await replaceSourceRequest(accepted, "unused");
    if (template.kind !== "project-source") return;
    const attempt = await preparer.prepare(
      {
        ...template,
        change: {
          ...template.change,
          changes: [
            {
              operation: "create-source-unit",
              path: "app/foo.ts",
              source: E.encode("export const value = 1;"),
            },
          ],
        },
      } as unknown as PreparationRequest,
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    expect(namedResolutions(attempt.prepared.facts.resolutions)).toEqual(
      namedResolutions(present.facts.resolutions),
    );
    expect(
      namedResolutions(attempt.prepared.facts.resolutions).find(
        (row) => row.specifier === "./foo.ts",
      ),
    ).toMatchObject({ status: "resolved", targetPath: "app/foo.ts" });
    expect(attempt.prepared.facts.projectFactSnapshotId).not.toBe(
      missing.facts.projectFactSnapshotId,
    );
    expect(missing.facts.diagnostics.some((row) => row.message.includes("./foo"))).toBe(true);
  });

  it("creating a stylesheet resolves a prior unresolved css import", async () => {
    const original = source(["app/main.ts", 'import "./theme.css"; export const current = 1;']);
    const accepted = await materialFromSource(original, 0);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    const template = await replaceSourceRequest(accepted, "unused");
    if (template.kind !== "project-source") return;
    const attempt = await preparer.prepare(
      {
        ...template,
        change: {
          ...template.change,
          changes: [
            {
              operation: "create-source-unit",
              path: "app/theme.css",
              source: E.encode(".theme { color: red; }"),
            },
          ],
        },
      } as unknown as PreparationRequest,
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    expect(attempt.work.resolution.resolutionFallbacks).toBe(0);
    expect(attempt.work.wholeProjectAffected).toBe(true);
    expect(
      attempt.prepared.facts.resolutions.find(
        (row) => row.sourcePath === "app/main.ts" && row.specifier === "./theme.css",
      ),
    ).toMatchObject({ status: "resolved", domain: "stylesheet", targetPath: "app/theme.css" });
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          ["app/main.ts", 'import "./theme.css"; export const current = 1;'],
          ["app/theme.css", ".theme { color: red; }"],
        ),
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: ["app/theme.css"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expect(attempt.prepared.facts.resolutions).toEqual(oracle.facts.resolutions);
    expect(attempt.prepared.facts.dependencies).toEqual(oracle.facts.dependencies);
  });

  it("returns typed cold-required only when retained resolution authority is missing", async () => {
    const accepted = await materialFromSource(
      source(["app/main.ts", 'import { value } from "./foo"; export const current = value;']),
      0,
    );
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    const template = await replaceSourceRequest(accepted, "unused");
    if (template.kind !== "project-source") return;
    const attempt = await preparer.prepare(
      {
        ...template,
        change: {
          ...template.change,
          changes: [
            {
              operation: "create-source-unit",
              path: "app/foo.ts",
              source: E.encode("export const value = 1;"),
            },
          ],
        },
      } as unknown as PreparationRequest,
      new AbortController().signal,
    );
    expect(attempt).toMatchObject({
      kind: "cold-required",
      reason: "accepted-facts-missing",
    });
  });

  it.each(["protocol", "native"] as const)(
    "%s body-only target edit keeps the importer resolution identity and does not parse the importer",
    async (lane) => {
      const importer = 'import { value } from "./foo"; export const current = value();';
      const beforeFoo = "export function value(): number { return 1; }";
      const afterFoo = "export function value(): number { return 2; }";
      const accepted = await materialFromSource(
        source(["app/main.ts", importer], ["app/foo.ts", beforeFoo]),
        0,
      );
      const nativeBasis = await nativeRecoveryRequest(accepted, accepted, []);
      const preparer = createColdProjectRevisionPreparer(provider(accepted));
      const recovered = await preparer.recover(
        lane === "native"
          ? { kind: "native-reconciliation", request: nativeBasis }
          : recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      expect(recovered.kind).toBe("recovered");
      if (recovered.kind !== "recovered") return;
      const prior = recovered.recovered[0]!.facts.resolutions.find(
        (row) => row.sourcePath === "app/main.ts" && row.specifier === "./foo.ts",
      );
      expect(prior?.status).toBe("resolved");
      const template = await replaceSourceRequest(accepted, "unused");
      if (template.kind !== "project-source") return;
      resetContentIndexTrace();
      const attempt = await preparer.prepare(
        await laneRequest(lane, accepted, nativeBasis, template, {
          nativeSource: source(["app/main.ts", importer], ["app/foo.ts", afterFoo]),
          sourceChanges: [
            {
              operation: "replace-source-unit",
              path: "app/foo.ts",
              expectedContentHash: await sourceContentHash(E.encode(beforeFoo)),
              source: E.encode(afterFoo),
            },
          ],
        }),
        new AbortController().signal,
      );
      expect(attempt.kind).toBe("prepared");
      if (attempt.kind !== "prepared") return;
      expect(PARSED_PATHS).toContain("app/foo.ts");
      expect(PARSED_PATHS).not.toContain("app/main.ts");
      expect(attempt.work.parsedSourceUnits).toBe(PARSED_PATHS.length);
      const next = attempt.prepared.facts.resolutions.find(
        (row) => row.sourcePath === "app/main.ts" && row.specifier === "./foo.ts",
      );
      expect(next).toEqual(prior);
      const oracle = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: source(["app/main.ts", importer], ["app/foo.ts", afterFoo]),
          assets: accepted.assets,
          derivationContext: context(),
          changedSourcePaths: ["app/foo.ts"],
          changedAssetPaths: [],
        },
        new AbortController().signal,
      );
      expect(attempt.prepared.facts.resolutions).toEqual(oracle.facts.resolutions);
      expect(next?.targetId).toBe(
        oracle.facts.resolutions.find(
          (row) => row.sourcePath === "app/main.ts" && row.specifier === "./foo.ts",
        )?.targetId,
      );
    },
  );

  it.each([
    [
      "inert comment",
      "export function value() { return 1; }",
      "export function value() { /* note */ return 1; }",
    ],
    [
      "NF-equal reprint",
      "export function value() { return 'same' }",
      'export function value() {\n  return "same";\n}',
    ],
  ] as const)(
    "%s keeps the project ID and importer target without parsing the importer",
    async (_label, beforeFoo, afterFoo) => {
      const importer = 'import { value } from "./foo"; export const current = value();';
      const accepted = await materialFromSource(
        source(["app/main.ts", importer], ["app/foo.ts", beforeFoo]),
        0,
      );
      const preparer = createColdProjectRevisionPreparer(provider(accepted));
      const recovered = await preparer.recover(
        recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      if (recovered.kind !== "recovered") throw new Error(`recovery: ${recovered.kind}`);
      const before = recovered.recovered[0]!.facts;
      const priorTarget = before.resolutions.find(
        (row) => row.sourcePath === "app/main.ts" && row.specifier === "./foo.ts",
      )?.targetId;
      const template = await replaceSourceRequest(accepted, "unused");
      if (template.kind !== "project-source") throw new TypeError("expected project change");
      PARSED_PATHS.length = 0;
      const attempt = await preparer.prepare(
        {
          ...template,
          change: {
            ...template.change,
            changes: [
              {
                operation: "replace-source-unit",
                path: "app/foo.ts",
                expectedContentHash: await sourceContentHash(E.encode(beforeFoo)),
                source: E.encode(afterFoo),
              },
            ],
          },
        } as unknown as PreparationRequest,
        new AbortController().signal,
      );
      if (attempt.kind !== "prepared") throw new Error(`preparation: ${attempt.kind}`);
      const after = attempt.prepared.facts;
      expect(after.source.manifest.manifestId).not.toBe(before.source.manifest.manifestId);
      expect(after.normalized.revision.normalizedProjectRevisionId).toBe(
        before.normalized.revision.normalizedProjectRevisionId,
      );
      expect(
        after.resolutions.find(
          (row) => row.sourcePath === "app/main.ts" && row.specifier === "./foo.ts",
        )?.targetId,
      ).toBe(priorTarget);
      expect(PARSED_PATHS).toContain("app/foo.ts");
      expect(PARSED_PATHS).not.toContain("app/main.ts");
    },
  );

  it.each(["protocol", "native"] as const)(
    "%s recomputes the importer when the target public contract changes and skips unrelated units",
    async (lane) => {
      const importer = 'import { value } from "./foo"; export const current = value();';
      const secondImporter = 'import { value } from "./foo"; export const secondary = value();';
      const negativeImporter =
        'import { missing } from "./absent"; export const negative = missing;';
      const beforeFoo = "export function value(): number { return 1; }";
      const afterFoo = 'export function value(): string { return "x"; }';
      const stable = "export function stable(): number { return 7; }";
      const accepted = await materialFromSource(
        source(
          ["app/main.ts", importer],
          ["app/second.ts", secondImporter],
          ["app/negative.ts", negativeImporter],
          ["app/foo.ts", beforeFoo],
          ["app/stable.ts", stable],
        ),
        0,
      );
      const nativeBasis = await nativeRecoveryRequest(accepted, accepted, []);
      const preparer = createColdProjectRevisionPreparer(provider(accepted));
      const recovered = await preparer.recover(
        lane === "native"
          ? { kind: "native-reconciliation", request: nativeBasis }
          : recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      expect(recovered.kind).toBe("recovered");
      if (recovered.kind !== "recovered") return;
      const priorPositive = recovered.recovered[0]!.facts.resolutions.filter(
        (row) => row.specifier === "./foo.ts" && row.imported === "value",
      );
      const priorNegative = recovered.recovered[0]!.facts.resolutions.find(
        (row) =>
          row.sourcePath === "app/negative.ts" &&
          row.specifier === "./absent" &&
          row.imported === "missing",
      );
      expect(priorPositive).toHaveLength(2);
      expect(priorNegative).toBeDefined();
      const template = await replaceSourceRequest(accepted, "unused");
      if (template.kind !== "project-source") return;
      resetContentIndexTrace();
      const attempt = await preparer.prepare(
        await laneRequest(lane, accepted, nativeBasis, template, {
          nativeSource: source(
            ["app/main.ts", importer],
            ["app/second.ts", secondImporter],
            ["app/negative.ts", negativeImporter],
            ["app/foo.ts", afterFoo],
            ["app/stable.ts", stable],
          ),
          sourceChanges: [
            {
              operation: "replace-source-unit",
              path: "app/foo.ts",
              expectedContentHash: await sourceContentHash(E.encode(beforeFoo)),
              source: E.encode(afterFoo),
            },
          ],
        }),
        new AbortController().signal,
      );
      expect(attempt.kind).toBe("prepared");
      if (attempt.kind !== "prepared") return;
      expect(PARSED_PATHS).toContain("app/foo.ts");
      expect(PARSED_PATHS).not.toContain("app/stable.ts");
      expect(PARSED_PATHS).not.toContain("app/negative.ts");
      expect(attempt.work.parsedSourceUnits).toBe(PARSED_PATHS.length);
      expect(attempt.work.resolution.resolutionFallbacks).toBe(0);
      const oracle = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: source(
            ["app/main.ts", importer],
            ["app/second.ts", secondImporter],
            ["app/negative.ts", negativeImporter],
            ["app/foo.ts", afterFoo],
            ["app/stable.ts", stable],
          ),
          assets: accepted.assets,
          derivationContext: context(),
          changedSourcePaths: ["app/foo.ts"],
          changedAssetPaths: [],
        },
        new AbortController().signal,
      );
      expect(attempt.prepared.facts.resolutions).toEqual(oracle.facts.resolutions);
      const nextPositive = attempt.prepared.facts.resolutions.filter(
        (row) => row.specifier === "./foo.ts" && row.imported === "value",
      );
      expect(nextPositive).toHaveLength(2);
      expect(nextPositive.map((row) => row.targetId)).toEqual(
        oracle.facts.resolutions
          .filter((row) => row.specifier === "./foo.ts" && row.imported === "value")
          .map((row) => row.targetId),
      );
      expect(
        nextPositive.every((row, index) => row.targetId !== priorPositive[index]!.targetId),
      ).toBe(true);
      expect(
        attempt.prepared.facts.resolutions.find(
          (row) =>
            row.sourcePath === "app/negative.ts" &&
            row.specifier === "./absent" &&
            row.imported === "missing",
        ),
      ).toBe(priorNegative);
      expect(attempt.prepared.facts.impact.affectedPaths).toEqual(
        oracle.facts.impact.affectedPaths,
      );
      expect(attempt.prepared.facts.impact.affectedPaths).not.toContain("app/stable.ts");
      expect(attempt.prepared.facts.impact.affectedPaths).not.toContain("app/negative.ts");
    },
  );

  it("preserves exact resolution work on parse failure, cancellation, throw, and retry", async () => {
    const importer = 'import { value } from "./foo"; export const current = value;';
    const accepted = await materialFromSource(
      source(["app/main.ts", importer], ["app/a.ts", "export function a(): number { return 1; }"]),
      0,
    );
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    const template = await replaceSourceRequest(accepted, "unused");
    if (template.kind !== "project-source") return;
    resetContentIndexTrace();
    const refused = await withResolutionInputTrace(() =>
      preparer.prepare(
        {
          ...template,
          change: {
            ...template.change,
            changes: [
              {
                operation: "create-source-unit",
                path: "app/foo.ts",
                source: E.encode("export const value = ("),
              },
            ],
          },
        } as unknown as PreparationRequest,
        new AbortController().signal,
      ),
    );
    expect(refused.kind).toBe("refused");
    expect(refused.work.parsedSourceUnits).toBe(PARSED_PATHS.length);
    expect(refused.work.resolution.resolutionFallbacks).toBe(0);
    expectActualResolutionWork(refused);

    resetContentIndexTrace();
    const controller = new AbortController();
    controller.abort();
    const cancelled = await withResolutionInputTrace(() =>
      preparer.prepare(
        {
          ...template,
          change: {
            ...template.change,
            changes: [
              {
                operation: "create-source-unit",
                path: "app/foo.ts",
                source: E.encode("export const value = 1;"),
              },
            ],
          },
        } as unknown as PreparationRequest,
        controller.signal,
      ),
    );
    expect(cancelled.kind).toBe("cancelled");
    expect(cancelled.work.parsedSourceUnits).toBe(0);
    expect(cancelled.work.resolution).toEqual(emptyResolutionWork());
    expectActualResolutionWork(cancelled);

    resetContentIndexTrace();
    const midFlightController = new AbortController();
    RESOLUTION_TRACE.abortController = midFlightController;
    RESOLUTION_TRACE.abortOperation = "resolutionTargetHashes";
    const partiallyCancelled = await withResolutionInputTrace(() =>
      preparer.prepare(
        {
          ...template,
          change: {
            ...template.change,
            changes: [
              {
                operation: "create-source-unit",
                path: "app/foo.ts",
                source: E.encode("export const value = 1;"),
              },
            ],
          },
        } as unknown as PreparationRequest,
        midFlightController.signal,
      ),
    );
    expect(partiallyCancelled.kind).toBe("cancelled");
    expect(partiallyCancelled.work.resolution.resolutionTargetHashes).toBe(1);
    expect(partiallyCancelled.work.resolution.resolutionParseUnits).toBe(1);
    expectActualResolutionWork(partiallyCancelled);

    resetContentIndexTrace();
    const created = await withResolutionInputTrace(() =>
      preparer.prepare(
        {
          ...template,
          change: {
            ...template.change,
            changes: [
              {
                operation: "create-source-unit",
                path: "app/foo.ts",
                source: E.encode("export const value = 1;"),
              },
            ],
          },
        } as unknown as PreparationRequest,
        new AbortController().signal,
      ),
    );
    expect(created.kind).toBe("prepared");
    if (created.kind !== "prepared") return;
    expect(created.work.parsedSourceUnits).toBe(PARSED_PATHS.length);
    // app/foo.ts, and its importer, whose `./foo` import node now names app/foo.ts.
    expect(created.work.resolution.resolutionParseUnits).toBe(2);
    expect(created.work.resolution.resolutionFallbacks).toBe(0);
    // The created module's export `value` reaches the importer, which is classified in check mode.
    // Its queries are first keyed from its accepted NF (`./foo`), which reads the absent
    // `app/foo.tsx` once per row.
    expectActualResolutionWork(created, {
      candidateDomainReads: 3,
      resolutionQueriesRead: 2,
      resolutionQueryRosterReads: 4,
      resolutionFactHashes: 2,
      dataReclassificationChecks: 1,
    });
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          ["app/main.ts", importer],
          ["app/a.ts", "export function a(): number { return 1; }"],
          ["app/foo.ts", "export const value = 1;"],
        ),
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: ["app/foo.ts"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expect(created.prepared.facts.resolutions).toEqual(oracle.facts.resolutions);
    const mainNf = (facts: typeof oracle.facts) =>
      facts.derived.files.find((file) => file.path === "app/main.ts")!.module.nf.id;
    expect(mainNf(created.prepared.facts)).toBe(mainNf(oracle.facts));
  });

  it("reports exact independently observed partial target work on terminal arms and retry", async () => {
    const opening = {
      kind: "project-opening" as const,
      source: source(
        ["app/a.ts", "export const a = 1;"],
        ["app/b.ts", "export const b = 2;"],
        ["app/c.ts", "export const c = 3;"],
      ),
      assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
      derivationContext: context(),
    };
    const preparer = createColdProjectRevisionPreparer(provider(null));
    const observedResolution: string[] = [];
    const prepare = (request: typeof opening = opening, signal = new AbortController().signal) =>
      withResolutionInputTrace(() =>
        observeResolutionPreparationV1(
          (operation) => {
            observedResolution.push(operation);
          },
          () => preparer.prepare(request, signal),
        ),
      );

    resetContentIndexTrace();
    observedResolution.length = 0;
    const refused = await prepare({
      ...opening,
      source: source(
        ["app/a.ts", "export const a = 1;"],
        ["app/b.css", ".broken {"],
        ["app/c.ts", "export const c = 3;"],
      ),
    });
    expect(refused.kind).toBe("refused");
    // A module's resolution inputs come from its normalization parse, which reaches the broken
    // stylesheet before `app/c.ts`.
    expect(RESOLUTION_TRACE.inputOperations).toEqual([
      { kind: "source-parsed", path: "app/a.ts" },
      { kind: "source-parsed", path: "app/b.css" },
    ]);
    expectIndependentResolutionWork(refused, observedResolution);

    resetContentIndexTrace();
    observedResolution.length = 0;
    RESOLUTION_TRACE.throwInput = { kind: "source-parsed", path: "app/b.ts" };
    const parseException = await prepare();
    expect(parseException.kind).toBe("refused");
    expect(RESOLUTION_TRACE.inputOperations).toEqual([
      { kind: "source-parsed", path: "app/a.ts" },
      { kind: "source-parsed", path: "app/b.ts" },
    ]);
    expectIndependentResolutionWork(parseException, observedResolution);

    resetContentIndexTrace();
    observedResolution.length = 0;
    RESOLUTION_TRACE.throwInput = { kind: "public-summary-normalized", path: "app/b.ts" };
    const exceptional = await prepare();
    expect(exceptional.kind).toBe("refused");
    expect(RESOLUTION_TRACE.inputOperations).toEqual([
      { kind: "source-parsed", path: "app/a.ts" },
      { kind: "source-parsed", path: "app/b.ts" },
      { kind: "source-parsed", path: "app/c.ts" },
      { kind: "public-summary-normalized", path: "app/a.ts" },
      { kind: "public-summary-normalized", path: "app/b.ts" },
    ]);
    expectIndependentResolutionWork(exceptional, observedResolution);

    resetContentIndexTrace();
    observedResolution.length = 0;
    const controller = new AbortController();
    RESOLUTION_TRACE.abortController = controller;
    RESOLUTION_TRACE.abortInput = { kind: "public-summary-normalized", path: "app/b.ts" };
    const cancelled = await prepare(opening, controller.signal);
    expect(cancelled.kind).toBe("cancelled");
    expect(RESOLUTION_TRACE.inputOperations).toEqual([
      { kind: "source-parsed", path: "app/a.ts" },
      { kind: "source-parsed", path: "app/b.ts" },
      { kind: "source-parsed", path: "app/c.ts" },
      { kind: "public-summary-normalized", path: "app/a.ts" },
      { kind: "public-summary-normalized", path: "app/b.ts" },
    ]);
    expectIndependentResolutionWork(cancelled, observedResolution);

    resetContentIndexTrace();
    observedResolution.length = 0;
    const retried = await prepare();
    expect(retried.kind).toBe("prepared");
    expect(RESOLUTION_TRACE.inputOperations).toEqual([
      { kind: "source-parsed", path: "app/a.ts" },
      { kind: "source-parsed", path: "app/b.ts" },
      { kind: "source-parsed", path: "app/c.ts" },
      { kind: "public-summary-normalized", path: "app/a.ts" },
      { kind: "public-summary-normalized", path: "app/b.ts" },
      { kind: "public-summary-normalized", path: "app/c.ts" },
    ]);
    expectIndependentResolutionWork(retried, observedResolution);
  });

  it("updates one retained query among many through the preparer", async () => {
    // A full query rewrite writes 16 rows and fails the < 8 write bounds below.
    const queries = 16;
    const imports = Array.from({ length: queries }, (_, index) => {
      const id = String(index).padStart(2, "0");
      return `import { v${id} } from "./t${id}";`;
    }).join("\n");
    const reads = Array.from(
      { length: queries },
      (_, index) => `v${String(index).padStart(2, "0")}`,
    );
    const main = `${imports}\nexport const current = [${reads.join(", ")}];`;
    const accepted = await materialFromSource(source(["app/main.ts", main]), 0);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    const recovered = await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(recovered.kind).toBe("recovered");
    if (recovered.kind !== "recovered") return;
    const prior = recovered.recovered[0]!.facts.resolutions;
    expect(namedResolutions(prior)).toHaveLength(queries);
    const template = await replaceSourceRequest(accepted, "unused");
    if (template.kind !== "project-source") return;
    resetContentIndexTrace();
    const createdText = "export const v08 = 1;";
    const attempt = await preparer.prepare(
      {
        ...template,
        change: {
          ...template.change,
          changes: [
            {
              operation: "create-source-unit",
              path: "app/t08.ts",
              source: E.encode(createdText),
            },
          ],
        },
      } as unknown as PreparationRequest,
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    // The importer's `./t08` import node turns from an unresolved to a project target, so the
    // importer is re-normalized; its other fifteen queries stay retained.
    const parsedProject = new Set(PARSED_PATHS.filter((path) => path.startsWith("app/")));
    expect(parsedProject).toEqual(new Set(["app/t08.ts", "app/main.ts"]));
    expect(attempt.work.parsedSourceUnits).toBe(PARSED_PATHS.length);
    expect(attempt.work.resolution.resolutionQueriesWritten).toBeLessThan(8);
    expect(attempt.work.resolution.candidateDomainWrites).toBeLessThan(8);
    expect(attempt.work.resolution.resolutionFallbacks).toBe(0);
    const namedPrior = namedResolutions(prior);
    const namedNext = namedResolutions(attempt.prepared.facts.resolutions);
    expect(namedNext).toHaveLength(queries);
    expect(namedNext[0]).toBe(namedPrior[0]);
    expect(namedNext[queries - 1]).toBe(namedPrior[queries - 1]);
    expect(namedNext.find((row) => row.imported === "v08")).toMatchObject({
      sourcePath: "app/main.ts",
      status: "resolved",
      targetPath: "app/t08.ts",
    });
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(["app/main.ts", main], ["app/t08.ts", createdText]),
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: ["app/t32.ts"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expect(namedResolutions(attempt.prepared.facts.resolutions)).toEqual(
      namedResolutions(oracle.facts.resolutions),
    );
  });

  it.each([
    { name: "another context", derivationContext: () => context(101) },
    {
      name: "another import resolution",
      derivationContext: () => contextWithImportResolution(101),
    },
  ])("refuses a successor under $name", async ({ derivationContext }) => {
    const accepted = await materialFromSource(
      source(["app/main.ts", 'import { value } from "./foo"; export const current = value;']),
      0,
    );
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    const template = await replaceSourceRequest(accepted, "unused");
    if (template.kind !== "project-source") return;
    resetContentIndexTrace();
    const attempt = await preparer.prepare(
      {
        ...template,
        derivationContext: derivationContext(),
        change: {
          ...template.change,
          changes: [
            {
              operation: "create-source-unit",
              path: "app/foo.ts",
              source: E.encode("export const value = 1;"),
            },
          ],
        },
      } as unknown as PreparationRequest,
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("refused");
    if (attempt.kind !== "refused") return;
    expect(attempt.diagnostics[0]).toMatchObject({ code: "KST_INTERNAL_FAULT", fault: "system" });
    expect(attempt.work.resolution).toEqual(emptyResolutionWork());
  });

  it("reads current compiler facts only for the addressed owner and its exact target", async () => {
    const unrelated = Array.from({ length: 128 }, (_, index): [string, string] => [
      `app/stable-${String(index).padStart(3, "0")}.ts`,
      `export const stable${index} = ${index};`,
    ]);
    const result = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          ["app/main.ts", 'import { value } from "./target"; export const current = value();'],
          ...unrelated,
          [
            "app/target.ts",
            [
              "export function value(): number { return 1; }",
              "export function unused(): number { return 2; }",
            ].join("\n"),
          ],
        ),
        assets: { revision: 1, assets: [] },
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    const visited: string[] = [];
    const [current] = currentOwnerCompilerFactsV1(
      result.facts,
      ["app/main.ts"],
      "app/main.ts#current" as SlotId,
      (path) => visited.push(path),
    );
    expect(current?.client?.ownerProject.files.map((row) => row.path)).toEqual(["app/main.ts"]);
    expect(current?.client?.verificationProject.files.map((row) => row.path)).toEqual([
      "app/main.ts",
    ]);
    expect(current?.client?.ownerCompilation.resolvedProjectSpecifiers).toMatchObject([
      {
        importerPath: "app/main.ts",
        routedSpecifier: "./target.ts",
        targetPath: "app/target.ts",
        exports: [{ authored: "value" }],
      },
    ]);
    expect(
      current?.client?.ownerCompilation.resolvedProjectSpecifiers[0]?.exports.map(
        (row) => row.authored,
      ),
    ).toEqual(["value"]);
    expect(new Set(visited)).toEqual(new Set(["app/main.ts", "app/target.ts"]));
  });

  it("retains current imported generic source across warm and cold derivation", async () => {
    const beforeMain = [
      'import type { Rows } from "./types.ts";',
      "export function App(props: { rows: Rows<{ id: string }> }) { return <div>before</div>; }",
    ].join("\n");
    const afterMain = beforeMain.replace("before", "after");
    const types = [
      'import type { Stream } from "./stream.ts";',
      "type RowsBase<T> = Stream<T[]>;",
      "export type Rows<T> = RowsBase<T>;",
    ].join("\n");
    const stream = "export type Stream<T> = () => T;";
    const projectSource = source(
      ["app/main.tsx", beforeMain],
      ["app/types.ts", types],
      ["app/stream.ts", stream],
    );
    const baseline = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: projectSource,
        assets: { revision: 1, assets: [] },
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    expect(baseline.facts.resolutions).toContainEqual(
      expect.objectContaining({
        sourcePath: "app/main.tsx",
        imported: "Rows",
        status: "resolved",
        targetPath: "app/types.ts",
      }),
    );
    expect(baseline.facts.dependencies).toContainEqual(
      expect.objectContaining({
        from: "app/main.tsx",
        to: "app/types.ts",
        kind: "module",
      }),
    );
    expect(baseline.facts.dependencies).toContainEqual(
      expect.objectContaining({
        from: "app/types.ts",
        to: "app/stream.ts",
        kind: "module",
      }),
    );
    const accepted = await materialFromSource(projectSource, 0);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    const request = await replaceSourceRequest(accepted, afterMain);
    PARSED_PATHS.length = 0;
    const attempt = await preparer.prepare(request, new AbortController().signal);
    if (attempt.kind !== "prepared") {
      throw new Error(
        `current imported type preparation ${attempt.kind}: ${JSON.stringify(
          "diagnostics" in attempt ? attempt.diagnostics : [],
        )}`,
      );
    }
    expect(PARSED_PATHS).not.toContain("app/types.ts");
    expect(PARSED_PATHS).not.toContain("app/stream.ts");

    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          ["app/main.tsx", afterMain],
          ["app/types.ts", types],
          ["app/stream.ts", stream],
        ),
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: ["app/main.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    const componentNfIdAt = (facts: typeof attempt.prepared.facts) =>
      facts.derived.files
        .find((file) => file.path === "app/main.tsx")!
        .module.componentNodes.get("App")!.nf.id;
    expect(componentNfIdAt(attempt.prepared.facts)).toEqual(componentNfIdAt(oracle.facts));

    const visited: string[] = [];
    const [current] = currentOwnerCompilerFactsV1(
      attempt.prepared.facts,
      ["app/main.tsx"],
      "app/main.tsx#App" as SlotId,
      (path) => visited.push(path),
    );
    expect(current?.client?.ownerCompilation.resolvedProjectSpecifiers).toMatchObject([
      {
        importerPath: "app/main.tsx",
        routedSpecifier: "./types.ts",
        targetPath: "app/types.ts",
        exports: [],
      },
    ]);
    expect(current?.client?.ownerProject.files.map((file) => file.path)).toEqual(["app/main.tsx"]);
    expect(new Set(visited)).toEqual(new Set(["app/main.tsx", "app/types.ts"]));

    const dataTypes = types.replace("Stream<T[]>", "AsyncIterable<T[]>");
    const targetPreparer = createColdProjectRevisionPreparer(provider(accepted));
    await targetPreparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    const target = accepted.source.files.find((file) => file.path === "app/types.ts")!;
    const targetTemplate = await replaceSourceRequest(accepted, beforeMain);
    if (targetTemplate.kind !== "project-source") return;
    PARSED_PATHS.length = 0;
    const targetAttempt = await targetPreparer.prepare(
      {
        ...targetTemplate,
        change: {
          ...targetTemplate.change,
          changes: [
            {
              operation: "replace-source-unit",
              path: "app/types.ts",
              expectedContentHash: await sourceContentHash(target.bytes),
              source: E.encode(dataTypes),
            },
          ],
        },
      } as PreparationRequest,
      new AbortController().signal,
    );
    if (targetAttempt.kind !== "prepared") {
      throw new Error(
        `current private type preparation ${targetAttempt.kind}: ${JSON.stringify(
          "diagnostics" in targetAttempt ? targetAttempt.diagnostics : [],
        )}`,
      );
    }
    expect(PARSED_PATHS).toContain("app/types.ts");
    expect(PARSED_PATHS).toContain("app/main.tsx");
    expect(PARSED_PATHS).not.toContain("app/stream.ts");
    const dataOracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          ["app/main.tsx", beforeMain],
          ["app/types.ts", dataTypes],
          ["app/stream.ts", stream],
        ),
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: ["app/types.ts"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expect(componentNfIdAt(targetAttempt.prepared.facts)).toEqual(
      componentNfIdAt(dataOracle.facts),
    );

    const dataStream = "export type Stream<T> = AsyncIterable<T>;";
    const streamPreparer = createColdProjectRevisionPreparer(provider(accepted));
    await streamPreparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    const streamTarget = accepted.source.files.find((file) => file.path === "app/stream.ts")!;
    const streamTemplate = await replaceSourceRequest(accepted, beforeMain);
    if (streamTemplate.kind !== "project-source") return;
    PARSED_PATHS.length = 0;
    const streamAttempt = await streamPreparer.prepare(
      {
        ...streamTemplate,
        change: {
          ...streamTemplate.change,
          changes: [
            {
              operation: "replace-source-unit",
              path: "app/stream.ts",
              expectedContentHash: await sourceContentHash(streamTarget.bytes),
              source: E.encode(dataStream),
            },
          ],
        },
      } as PreparationRequest,
      new AbortController().signal,
    );
    if (streamAttempt.kind !== "prepared") {
      throw new Error(
        `current transitive type preparation ${streamAttempt.kind}: ${JSON.stringify(
          "diagnostics" in streamAttempt ? streamAttempt.diagnostics : [],
        )}`,
      );
    }
    expect(PARSED_PATHS).toContain("app/stream.ts");
    expect(PARSED_PATHS).toContain("app/types.ts");
    expect(PARSED_PATHS).toContain("app/main.tsx");
    const streamOracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          ["app/main.tsx", beforeMain],
          ["app/types.ts", types],
          ["app/stream.ts", dataStream],
        ),
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: ["app/stream.ts"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expect(componentNfIdAt(streamAttempt.prepared.facts)).toEqual(
      componentNfIdAt(streamOracle.facts),
    );
  });

  it("keeps current imported-call spans from the native syntax producer", async () => {
    const beforeMain = [
      'import { alpha as value } from "./a";',
      "function other(): number { return 1; }",
      "export function current(): number { return (value)(other()); }",
    ].join("\n");
    const afterMain = [
      'import { beta as value } from "./b";',
      'import { gamma } from "./c";',
      "function other(): number { return 1; }",
      "export function current(): number { return (value)(other()) + (gamma)(); }",
    ].join("\n");
    const beforeB = "export function beta(value: number): number { return value + 1; }";
    const afterB = "export function beta(value: number): number { return value + 2; }";
    const retainedQuery = [
      'import { query } from "@solidjs/router";',
      'export const gamma = query(async (): Promise<number> => { "use server"; return 3; }, "gamma");',
    ].join("\n");
    const accepted = await materialFromSource(
      source(
        ["app/a.ts", "export function alpha(value: number): number { return value; }"],
        ["app/b.ts", beforeB],
        ["app/c.ts", retainedQuery],
        ["app/main.ts", beforeMain],
      ),
      0,
    );
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    const template = await replaceSourceRequest(accepted, "unused");
    if (template.kind !== "project-source") return;
    const priorMain = accepted.source.files.find((row) => row.path === "app/main.ts")!;
    const priorB = accepted.source.files.find((row) => row.path === "app/b.ts")!;
    const attempt = await preparer.prepare(
      {
        ...template,
        change: {
          ...template.change,
          changes: [
            {
              operation: "replace-source-unit",
              path: "app/main.ts",
              expectedContentHash: await sourceContentHash(priorMain.bytes),
              source: E.encode(afterMain),
            },
            {
              operation: "replace-source-unit",
              path: "app/b.ts",
              expectedContentHash: await sourceContentHash(priorB.bytes),
              source: E.encode(afterB),
            },
          ],
        },
      } as unknown as PreparationRequest,
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          ["app/a.ts", "export function alpha(value: number): number { return value; }"],
          ["app/b.ts", afterB],
          ["app/c.ts", retainedQuery],
          ["app/main.ts", afterMain],
        ),
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: ["app/main.ts"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expect(nativeFactRowsV1(attempt.prepared.facts.derived)).toEqual(
      nativeFactRowsV1(oracle.facts.derived),
    );
    const [current] = currentOwnerCompilerFactsV1(
      attempt.prepared.facts,
      ["app/main.ts"],
      "app/main.ts#current" as SlotId,
      () => {},
    );
    expect(current?.client?.ownerProject.files[0]?.imports[0]?.specifier).toBe("./b.ts");
    expect(current?.client?.ownerProject.files[0]?.unresolvedProjectImports ?? []).toEqual([]);
    expect(issuedSpansOfV1(current!.client!.ownerProject.files[0]!)).not.toBeNull();
    expect(current?.client?.ownerCompilation.resolvedProjectSpecifiers[0]?.routedSpecifier).toBe(
      "./b.ts",
    );
  });

  it("classifies retargeted imported query/action calls from current producer facts", async () => {
    const nativeModule = (suffix: string) =>
      [
        'import { query, action } from "@solidjs/router";',
        `export const q${suffix} = query(async (value: number): Promise<number> => { "use server"; return value; }, "q${suffix}");`,
        `export const a${suffix} = action(async (): Promise<number> => { "use server"; return 1; });`,
      ].join("\n");
    const main = (target: string, suffix: string) =>
      [
        `import { q${suffix} as read, a${suffix} as mutate } from "./${target}";`,
        "export function current(): unknown { return [(read)(1), (mutate)()]; }",
      ].join("\n");
    const beforeMain = main("a", "A");
    const afterMain = main("b", "B");
    const accepted = await materialFromSource(
      source(
        ["app/a.ts", nativeModule("A")],
        ["app/b.ts", nativeModule("B")],
        ["app/main.ts", beforeMain],
      ),
      0,
    );
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    const template = await replaceSourceRequest(accepted, "unused");
    if (template.kind !== "project-source") return;
    const priorMain = accepted.source.files.find((row) => row.path === "app/main.ts")!;
    const request = {
      ...template,
      change: {
        ...template.change,
        changes: [
          {
            operation: "replace-source-unit",
            path: "app/main.ts",
            expectedContentHash: await sourceContentHash(priorMain.bytes),
            source: E.encode(afterMain),
          },
        ],
      },
    } as unknown as PreparationRequest;
    const attempt = await preparer.prepare(request, new AbortController().signal);
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    const repeated = await preparer.prepare(request, new AbortController().signal);
    expect(repeated.kind).toBe("prepared");
    if (repeated.kind !== "prepared") return;
    expect(repeated.prepared.correspondence).toEqual(attempt.prepared.correspondence);
    expect(repeated.prepared.facts.impact).toEqual(attempt.prepared.facts.impact);
    expect(repeated.prepared.facts.roots).toEqual(attempt.prepared.facts.roots);
    expect(repeated.prepared.facts.projectFactSnapshotId).toBe(
      attempt.prepared.facts.projectFactSnapshotId,
    );
    expect(repeated.prepared.input).toEqual(attempt.prepared.input);
    expect(repeated.prepared.derivationContextId).toBe(attempt.prepared.derivationContextId);
    expect(repeated.prepared.occurrenceRequest).toEqual(attempt.prepared.occurrenceRequest);
    expect(repeated.prepared.nativeContent).toEqual(attempt.prepared.nativeContent);
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(
          ["app/a.ts", nativeModule("A")],
          ["app/b.ts", nativeModule("B")],
          ["app/main.ts", afterMain],
        ),
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: ["app/main.ts"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expect(nativeFactRowsV1(attempt.prepared.facts.derived)).toEqual(
      nativeFactRowsV1(oracle.facts.derived),
    );
    expect(callEdgesAt(attempt.prepared.facts, "app/main.ts")).toEqual([
      { kind: "query-read", targetPath: "app/b.ts" },
      { kind: "action-call", targetPath: "app/b.ts" },
    ]);
    expect(nativeFactsViewOfV1(attempt.prepared.facts).argumentSites("app/main.ts")).toMatchObject([
      { role: "query-argument", index: 0 },
    ]);
    const [current] = currentOwnerCompilerFactsV1(
      attempt.prepared.facts,
      ["app/main.ts"],
      "app/main.ts#current" as SlotId,
      () => {},
    );
    // The owner verifies against the module its query read names (its action call alone would not
    // join it).
    expect(current!.client!.nativeEvidence).toMatchObject({ queries: true, actions: true });
    expect(current!.client!.verificationProject.files.map((file) => file.path)).toEqual([
      "app/b.ts",
      "app/main.ts",
    ]);
  });

  it("replaces warm component render edges with the exact cold direct-return facts", async () => {
    const before = [
      "export function App() { return <main />; }",
      "export function Wrapper() { return <App />; }",
      "",
    ].join("\n");
    const after = [
      "export function App() { return <main />; }",
      "export function Wrapper() { return App(); }",
      "",
    ].join("\n");
    const accepted = await materialFromSource(source(["app/main.tsx", before]), 0);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );

    const attempt = await preparer.prepare(
      await replaceSourceRequest(accepted, after),
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: source(["app/main.tsx", after]),
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: ["app/main.tsx"],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );

    expect(nativeFactRowsV1(attempt.prepared.facts.derived)).toEqual(
      nativeFactRowsV1(oracle.facts.derived),
    );
    // Wrapper's one render edge is its returned direct call of App.
    expect(renderTargetsAt(attempt.prepared.facts, "app/main.tsx")).toEqual(["app/main.tsx"]);
    expect(
      nativeFactsViewOfV1(attempt.prepared.facts)
        .calls("app/main.tsx")
        .filter((call) => call.returned),
    ).toMatchObject([
      {
        edge: {
          kind: "direct-call",
          target: { kind: "decl", key: { modulePath: "app/main.tsx", localName: "App" } },
        },
      },
    ]);
  });

  it("rebinds and removes returned imported JSX edges exactly like a cold derivation", async () => {
    const before = [
      'import { A as View } from "./view-a";',
      "export function Wrapper() { return <View />; }",
      "",
    ].join("\n");
    const accepted = await materialFromSource(
      source(
        ["app/main.tsx", before],
        ["app/view-a.tsx", "export function A() { return <main>A</main>; }"],
        ["app/view-b.tsx", "export function B() { return <main>B</main>; }"],
      ),
      0,
    );
    const variants = [
      {
        source: [
          'import { B as View } from "./view-b";',
          "export function Wrapper() { return <View />; }",
          "",
        ].join("\n"),
        targetPath: "app/view-b.tsx",
      },
      {
        source: "export function Wrapper() { return <main />; }\n",
        targetPath: null,
      },
    ] as const;

    for (const variant of variants) {
      const preparer = createColdProjectRevisionPreparer(provider(accepted));
      await preparer.recover(
        recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      const attempt = await preparer.prepare(
        await replaceSourceRequest(accepted, variant.source),
        new AbortController().signal,
      );
      expect(attempt.kind).toBe("prepared");
      if (attempt.kind !== "prepared") continue;
      const oracle = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: source(
            ["app/main.tsx", variant.source],
            ["app/view-a.tsx", "export function A() { return <main>A</main>; }"],
            ["app/view-b.tsx", "export function B() { return <main>B</main>; }"],
          ),
          assets: accepted.assets,
          derivationContext: context(),
          changedSourcePaths: ["app/main.tsx"],
          changedAssetPaths: [],
        },
        new AbortController().signal,
      );

      expect(nativeFactRowsV1(attempt.prepared.facts.derived)).toEqual(
        nativeFactRowsV1(oracle.facts.derived),
      );
      expect(renderTargetsAt(attempt.prepared.facts, "app/main.tsx")).toEqual(
        variant.targetPath === null ? [] : [variant.targetPath],
      );
    }
  });

  it("rebinds returned imported JSX when only the target coordinates change", async () => {
    const importer = [
      'import { A } from "./view";',
      "export function Wrapper() { return <A />; }",
      "",
    ].join("\n");
    const beforeTarget = "export function A() { return <main />; }\n";
    const afterTarget = [
      "// Shift source coordinates without changing the public component contract.",
      "export function A() { return <main />; }",
      "",
    ].join("\n");
    const accepted = await materialFromSource(
      source(
        ["app/main.tsx", importer],
        ["app/other.ts", "export const other = 1;\n"],
        ["app/view.tsx", beforeTarget],
      ),
      0,
    );
    const template = await replaceSourceRequest(accepted, "unused");
    if (template.kind !== "project-source") return;
    const priorTarget = accepted.source.files.find((row) => row.path === "app/view.tsx")!;
    const priorOther = accepted.source.files.find((row) => row.path === "app/other.ts")!;
    for (const multiSource of [false, true]) {
      const preparer = createColdProjectRevisionPreparer(provider(accepted));
      await preparer.recover(
        recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      const attempt = await preparer.prepare(
        {
          ...template,
          change: {
            ...template.change,
            changes: [
              ...(multiSource
                ? [
                    {
                      operation: "replace-source-unit" as const,
                      path: "app/other.ts",
                      expectedContentHash: await sourceContentHash(priorOther.bytes),
                      source: E.encode("export const other = 2;\n"),
                    },
                  ]
                : []),
              {
                operation: "replace-source-unit",
                path: "app/view.tsx",
                expectedContentHash: await sourceContentHash(priorTarget.bytes),
                source: E.encode(afterTarget),
              },
            ],
          },
        } as unknown as PreparationRequest,
        new AbortController().signal,
      );
      expect(attempt.kind).toBe("prepared");
      if (attempt.kind !== "prepared") continue;
      const oracle = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: source(
            ["app/main.tsx", importer],
            [
              "app/other.ts",
              multiSource ? "export const other = 2;\n" : "export const other = 1;\n",
            ],
            ["app/view.tsx", afterTarget],
          ),
          assets: accepted.assets,
          derivationContext: context(),
          changedSourcePaths: multiSource ? ["app/other.ts", "app/view.tsx"] : ["app/view.tsx"],
          changedAssetPaths: [],
        },
        new AbortController().signal,
      );

      expect(nativeFactRowsV1(attempt.prepared.facts.derived)).toEqual(
        nativeFactRowsV1(oracle.facts.derived),
      );
      expect(nativeFactsViewOfV1(attempt.prepared.facts).renderEdges("app/main.tsx")).toEqual(
        nativeFactsViewOfV1(oracle.facts).renderEdges("app/main.tsx"),
      );
    }
  });

  it("retains stylesheet selection without scanning the warm resolution roster", async () => {
    const accepted = await materialFromSource(
      source(
        ["app/main.ts", 'import { value } from "./target"; export const current = value();'],
        ["app/target.ts", "export function value(): number { return 1; }"],
        ...Array.from({ length: 8 }, (_, index): [string, string] => [
          `app/stable-${String(index).padStart(3, "0")}.ts`,
          `import { value } from "./target"; export const stable${index} = value;`,
        ]),
      ),
      0,
    );
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    const attempt = await preparer.prepare(
      await replaceSourceRequest(
        accepted,
        'import { value } from "./target"; export const current = value() + 1;',
      ),
      new AbortController().signal,
    );
    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    const operations: string[] = [];
    let rosterVisits = 0;
    const originalSome = Array.prototype.some;
    const some = vi.spyOn(Array.prototype, "some").mockImplementation(function (
      this: unknown[],
      predicate: (value: unknown, index: number, array: unknown[]) => unknown,
      thisArg?: unknown,
    ) {
      if (this !== attempt.prepared.facts.resolutions) {
        return originalSome.call(this, predicate, thisArg);
      }
      return originalSome.call(this, (value, index, array) => {
        rosterVisits += 1;
        return predicate.call(thisArg, value, index, array);
      });
    });
    const selectsStyle = await observeResolutionPreparationV1(
      (operation) => operations.push(operation),
      async () => currentProjectSelectsStyleV1(attempt.prepared.facts),
    ).finally(() => some.mockRestore());
    expect(selectsStyle).toBe(false);
    expect(attempt.prepared.facts.resolutions.length).toBeGreaterThan(8);
    expect(rosterVisits).toBe(0);
    expect(operations.filter((operation) => operation === "resolutionSummaryReads")).toHaveLength(
      1,
    );
  });

  it.each([
    {
      selects: true,
      text: 'import { Badge } from "karst/catalog";\nexport function App(props: {}) { return <main><Badge>Home</Badge></main>; }',
    },
    {
      selects: false,
      text: 'import { provideApp } from "karst/catalog";\nexport function App(props: {}) { provideApp({}); return <main>Home</main>; }',
    },
  ])(
    "selects style for a successor whose first catalog import arrives without any stylesheet: $selects (#1043)",
    async ({ selects, text }) => {
      // The catalog stylesheet ships on a catalog import alone. The join skips style
      // for a successor of a style-less revision unless this predicate holds, so it must see the
      // import, not only resolved stylesheets. `provideApp` alone renders no catalog class.
      const accepted = await materialFromSource(
        source(["app/main.tsx", "export function App(props: {}) { return <main>Home</main>; }"]),
        0,
      );
      const preparer = createColdProjectRevisionPreparer(provider(accepted));
      await preparer.recover(
        recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      const attempt = await preparer.prepare(
        await replaceSourceRequest(accepted, text),
        new AbortController().signal,
      );
      expect(attempt.kind).toBe("prepared");
      if (attempt.kind !== "prepared") return;
      expect(attempt.prepared.facts.resolutions.some((row) => row.domain === "stylesheet")).toBe(
        false,
      );
      expect(currentProjectSelectsStyleV1(attempt.prepared.facts)).toBe(selects);
    },
  );

  it("prepares a successor beside a module-level destructured native signal", async () => {
    // The product path. `const [count, setCount] = createSignal(0)` at module
    // scope binds two names; only `count` owns the declaration. Pairing `count`
    // alone refused the NEXT edit as a system fault, `a multi-binding source
    // row is only partially paired`, so the whole revision was unpreparable.
    const app = (label: string) =>
      'import { createSignal } from "solid-js";\n' +
      "const [count, setCount] = createSignal(0);\n" +
      "export function App(props: {}) {\n" +
      `  return <button onClick={() => setCount(count() + 1)}>${label}{count()}</button>;\n` +
      "}\n";
    const accepted = await materialFromSource(source(["app/main.tsx", app("a")]), 0);
    const preparer = createColdProjectRevisionPreparer(provider(accepted));
    const recovery = await preparer.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
    );
    expect(recovery.kind).toBe("recovered");
    if (recovery.kind !== "recovered") return;
    const attempt = await preparer.prepare(
      await replaceSourcePathRequest(accepted, "app/main.tsx", app("b")),
      new AbortController().signal,
    );

    expect(attempt.kind).toBe("prepared");
    if (attempt.kind !== "prepared") return;
    if (attempt.prepared.correspondence.kind !== "successor") throw new TypeError("no successor");
    const transition = attempt.prepared.correspondence.value;
    if (transition.kind !== "direct") throw new TypeError("expected a direct correspondence");
    const declarations = transition.declarations;
    // The statement is byte-identical, so both of its binders pair on exact content.
    expect(
      declarations.filter(
        (row) => row.previous.scope === "module" && row.previous.localName !== "App",
      ),
    ).toEqual([
      {
        previous: { scope: "module", modulePath: "app/main.tsx", localName: "count" },
        next: { scope: "module", modulePath: "app/main.tsx", localName: "count" },
        identity: "equal",
        evidence: "exact-content",
      },
      {
        previous: { scope: "module", modulePath: "app/main.tsx", localName: "setCount" },
        next: { scope: "module", modulePath: "app/main.tsx", localName: "setCount" },
        identity: "equal",
        evidence: "exact-content",
      },
    ]);
    const signalRow = attempt.prepared.authoredSites?.nextRoster.rows.find(
      (row) =>
        row.kind === "declaration" &&
        row.declarations.some((value) => value.localName === "setCount"),
    );
    expect(signalRow).toBeDefined();
    expect(
      transition.authoredSites.find(
        (row) => "next" in row && JSON.stringify(row.next) === JSON.stringify(signalRow!.ref),
      )?.kind,
    ).toBe("preserve");
  });

  it.each([
    [
      "component signal shrink",
      'const [label, setLabel] = createSignal("x")',
      'const [label] = createSignal("x")',
    ],
    [
      "component signal grow",
      'const [label] = createSignal("x")',
      'const [label, setLabel] = createSignal("x")',
    ],
    [
      "component signal rename",
      'const [label, setLabel] = createSignal("x")',
      'const [label, setText] = createSignal("x")',
    ],
    ["component array grow", "const [left, right] = pair", "const [left, right, extra] = pair"],
    ["component array shrink", "const [left, right] = pair", "const [left] = pair"],
    ["component array rename", "const [left, right] = pair", "const [left, other] = pair"],
    ["module array grow", "const [first, second] = pair", "const [first, second, third] = pair"],
    ["module array shrink", "const [first, second] = pair", "const [first] = pair"],
    ["module array rename", "const [first, second] = pair", "const [first, other] = pair"],
    [
      "module signal rename",
      "const [total, setTotal] = createSignal(0)",
      "const [total, setSum] = createSignal(0)",
    ],
  ] as const)(
    "prepares a %s as a remove plus an add and keeps unchanged neighbours",
    async (_name, from, to) => {
      // A multi-binding statement pairs only when every binder corresponds one to
      // one. A grown, shrunk or renamed destructuring is a remove plus an add, so its state resets,
      // while the unchanged signal statement beside it preserves.
      const path = "app/main.tsx";
      const base =
        'import { createSignal } from "solid-js";\n' +
        "const pair = [1, 2, 3];\n" +
        "const [first, second] = pair;\n" +
        "const [total, setTotal] = createSignal(0);\n" +
        "export function App(props: {}) {\n" +
        "  const [count, setCount] = createSignal(0);\n" +
        '  const [label, setLabel] = createSignal("x");\n' +
        "  const [left, right] = pair;\n" +
        "  return <button onClick={() => setCount(count() + 1)}>{first}{left}{label()}{count()}{total()}</button>;\n" +
        "}\n";
      const before = from.startsWith("const [label]") ? base.replace(to, from) : base;
      expect(before).toContain(from);
      const accepted = await materialFromSource(source([path, before]), 0);
      const preparer = createColdProjectRevisionPreparer(provider(accepted));
      const recovery = await preparer.recover(
        recoveryBasis(accepted),
        "accepted-facts-missing",
        new AbortController().signal,
      );
      if (recovery.kind !== "recovered") throw new Error(`recovery: ${recovery.kind}`);
      const attempt = await preparer.prepare(
        await replaceSourcePathRequest(accepted, path, before.replace(from, to)),
        new AbortController().signal,
      );
      if (attempt.kind !== "prepared") {
        throw new Error(
          `preparation: ${attempt.kind} ${JSON.stringify("diagnostics" in attempt ? attempt.diagnostics : {})}`,
        );
      }
      if (attempt.prepared.correspondence.kind !== "successor") throw new TypeError("no successor");
      const transition = attempt.prepared.correspondence.value;
      if (transition.kind !== "direct") throw new TypeError("expected a direct correspondence");
      const sites = attempt.prepared.authoredSites!;
      const statement = (roster: typeof sites.nextRoster, localName: string) => {
        const row = roster.rows.find(
          (candidate) =>
            candidate.kind === "declaration" &&
            candidate.declarations.some((value) => value.localName === localName),
        );
        if (row === undefined) throw new TypeError(`no declaration row binds ${localName}`);
        return row;
      };
      const siteKind = (row: ReturnType<typeof statement>, side: "previous" | "next") =>
        transition.authoredSites.find(
          (candidate) =>
            side in candidate &&
            JSON.stringify((candidate as Record<typeof side, unknown>)[side]) ===
              JSON.stringify(row.ref),
        )?.kind;
      const edited = /\[(\w+)/u.exec(to)![1]!;
      const editedNames = new Set(
        [...from.matchAll(/\w+(?=[,\]])/gu), ...to.matchAll(/\w+(?=[,\]])/gu)].map(
          (match) => match[0],
        ),
      );
      expect(siteKind(statement(sites.previousRoster, edited), "previous")).toBe("remove");
      expect(siteKind(statement(sites.nextRoster, edited), "next")).toBe("add");
      expect(
        transition.declarations.filter(
          (row) => editedNames.has(row.previous.localName) || editedNames.has(row.next.localName),
        ),
      ).toEqual([]);
      for (const neighbour of ["count", "label", "left", "total"].filter(
        (name) => !editedNames.has(name),
      )) {
        expect(siteKind(statement(sites.nextRoster, neighbour), "next")).toBe("preserve");
      }
    },
  );

  it("keeps an importer's value edges through a barrel whose re-export target an edit changes", async () => {
    // A barrel re-derived without its re-export target used to record the re-export as
    // unresolved, dropping Page's value edge to the component; the next addressed server
    // rebuild then failed to resolve Page's import (KST_AUTHORING_COORDINATION_FAILED).
    const main = "app/main.tsx";
    const card = "app/ui/Card.tsx";
    const format = "app/ui/format.ts";
    const barrel = "app/ui/index.ts";
    const page = "app/Page.tsx";
    const files: Record<string, string> = {
      [main]:
        'import { Page } from "./Page";\nexport function App() {\n  return <main><Page /></main>;\n}\n',
      [card]:
        'import { formatTitle } from "./format";\n' +
        "export function Card(props: { title: string }) {\n  return <h3>{formatTitle(props.title)}</h3>;\n}\n",
      [format]:
        "export function formatTitle(title: string): string {\n  return title.toUpperCase();\n}\n",
      [barrel]: 'export { Card } from "./Card";\n',
      [page]:
        'import { Card } from "./ui/index";\nexport function Page() {\n  return <section><Card title="a" /><p>page</p></section>;\n}\n',
    };
    const initial = await materialFromSource(source(...Object.entries(files)), 0);
    const advancing = advancingProvider(initial);
    const preparer = createColdProjectRevisionPreparer(advancing);
    expect(
      (
        await preparer.recover(
          recoveryBasis(initial),
          "accepted-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");
    let current = initial;
    const text = (path: string) =>
      new TextDecoder().decode(current.source.files.find((row) => row.path === path)!.bytes);
    // A replace, a component rename across three modules, a helper rename across two, then a replace.
    const rename = (paths: string[], from: RegExp, to: string) =>
      paths.map((path) => [path, text(path).replace(from, to)] as const);
    const batches: {
      edits: () => (readonly [string, string])[];
      changed: string[];
      component: string;
    }[] = [
      {
        edits: () => [[card, text(card).replace("<h3>", "<h4>").replace("</h3>", "</h4>")]],
        changed: [card],
        component: "Card",
      },
      {
        edits: () => rename([page, card, barrel], /(?<!\.\/)\bCard\b/gu, "Tile"),
        changed: [page, card, barrel],
        component: "Tile",
      },
      {
        edits: () => rename([card, format], /\bformatTitle\b/gu, "displayTitle"),
        changed: [card, format],
        component: "Tile",
      },
      {
        edits: () => [
          [
            page,
            'import { Tile } from "./ui/index";\n' +
              'export function Page() {\n  return <section><Tile title="b" /></section>;\n}\n',
          ],
        ],
        changed: [page],
        component: "Tile",
      },
    ];
    for (const [index, batch] of batches.entries()) {
      const attempt = await preparer.prepare(
        await replaceSourcePathsRequest(current, batch.edits()),
        new AbortController().signal,
      );
      if (attempt.kind !== "prepared")
        throw new Error(
          `batch ${index}: ${attempt.kind} ${JSON.stringify(
            "diagnostics" in attempt ? attempt.diagnostics : {},
          )}`,
        );
      expect([...attempt.prepared.facts.impact.changedPaths].sort()).toEqual(
        [...batch.changed].sort(),
      );
      const accepted = acceptPreparedSuccessor(attempt);
      advancing.advance(accepted);
      preparer.retainAccepted(attempt.prepared, accepted.accepted);
      current = accepted;
      // Page's use of the component resolves through the barrel to its declaration, as cold facts do.
      const cold = (
        await deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: current.source,
            assets: current.assets,
            derivationContext: context(),
          },
          new AbortController().signal,
        )
      ).facts;
      expect(
        nativeFactsViewOfV1(attempt.prepared.facts)
          .references(page)
          .flatMap((row) =>
            row.value.kind === "decl" && row.value.key.modulePath !== page
              ? [[row.name, row.value.key.modulePath, row.value.key.localName]]
              : [],
          ),
      ).toEqual([[batch.component, card, batch.component]]);
      expect(nativeFactRowsV1(attempt.prepared.facts.derived)).toEqual(
        nativeFactRowsV1(cold.derived),
      );
    }
    expect(text(barrel)).toBe('export { Tile } from "./Card";\n');
    expect(text(card)).toBe(
      'import { displayTitle } from "./format";\n' +
        "export function Tile(props: { title: string }) {\n  return <h4>{displayTitle(props.title)}</h4>;\n}\n",
    );
    expect(text(page)).toBe(
      'import { Tile } from "./ui/index";\n' +
        'export function Page() {\n  return <section><Tile title="b" /></section>;\n}\n',
    );
  });

  /** Prepares one warm source edit of `path`, accepts it, and returns it with cold facts for the same source. */
  async function warmEditAgainstCold(files: Record<string, string>, path: string, next: string) {
    const initial = await materialFromSource(source(...Object.entries(files)), 0);
    const preparer = createColdProjectRevisionPreparer(provider(initial));
    expect(
      (
        await preparer.recover(
          recoveryBasis(initial),
          "accepted-facts-missing",
          new AbortController().signal,
        )
      ).kind,
    ).toBe("recovered");
    const attempt = await preparer.prepare(
      await replaceSourcePathRequest(initial, path, next),
      new AbortController().signal,
    );
    if (attempt.kind !== "prepared")
      throw new Error(
        `${attempt.kind} ${JSON.stringify("diagnostics" in attempt ? attempt.diagnostics : {})}`,
      );
    const accepted = acceptPreparedSuccessor(attempt);
    const cold = (
      await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: accepted.source,
          assets: accepted.assets,
          derivationContext: context(),
        },
        new AbortController().signal,
      )
    ).facts;
    return { attempt, cold };
  }

  it("keeps a re-exporter's whole-statement resolution row when an importer through it is edited", async () => {
    // Cold derivation resolves `export ... from` as a whole statement too; a warm successor must
    // keep the re-exporter's rows, or it is marked resolution-changed.
    const page = "app/Page.tsx";
    const files: Record<string, string> = {
      "app/main.tsx":
        'import { Page } from "./Page";\nexport function App() {\n  return <main><Page /></main>;\n}\n',
      "app/ui/types.ts": "export type Title = string;\n",
      "app/ui/tb.ts": 'export type { Title } from "./types";\n',
      [page]:
        'import type { Title } from "./ui/tb";\n' +
        'export function Page() {\n  const title: Title = "a";\n  return <p>{title}</p>;\n}\n',
    };
    const { attempt, cold } = await warmEditAgainstCold(
      files,
      page,
      files[page]!.replace('"a"', '"b"'),
    );
    expect(cold.resolutions).toContainEqual(
      expect.objectContaining({
        sourcePath: "app/ui/tb.ts",
        specifier: "./types.ts",
        imported: null,
        local: null,
        status: "resolved",
        targetPath: "app/ui/types.ts",
      }),
    );
    expect(attempt.prepared.facts.resolutions).toEqual(cold.resolutions);
    expect(nativeFactRowsV1(attempt.prepared.facts.derived)).toEqual(
      nativeFactRowsV1(cold.derived),
    );
    expect([...attempt.prepared.facts.impact.changedPaths]).toEqual([page]);
  });

  it("parses neither a barrel nor its re-export targets for an edit of an importer through it", async () => {
    const page = "app/Page.tsx";
    const names = ["A", "B", "C", "D", "E", "F", "G", "H"];
    const files: Record<string, string> = Object.fromEntries([
      [
        "app/main.tsx",
        'import { Page } from "./Page";\nexport function App() {\n  return <main><Page /></main>;\n}\n',
      ],
      ["app/ui/index.ts", names.map((name) => `export { ${name} } from "./${name}";\n`).join("")],
      ...names.map((name) => [
        `app/ui/${name}.tsx`,
        `export function ${name}() {\n  return <p>${name}</p>;\n}\n`,
      ]),
      [
        page,
        'import { A } from "./ui/index";\nexport function Page() {\n  return <section><A /></section>;\n}\n',
      ],
    ]);
    const { attempt, cold } = await warmEditAgainstCold(
      files,
      page,
      files[page]!.replace("<A />", "<A /><A />"),
    );
    // Page's native facts resolve through the barrel on read, so the barrel and A..H stay
    // unparsed. Page's body is outside its public contract, so its importer stays unparsed too.
    expect(attempt.work.resolution.resolutionFallbacks).toBe(0);
    expect(attempt.work.parsedSourceUnits).toBe(1);
    expect(attempt.prepared.facts.resolutions).toEqual(cold.resolutions);
    expect(nativeFactRowsV1(attempt.prepared.facts.derived)).toEqual(
      nativeFactRowsV1(cold.derived),
    );
  });

  it("follows an exported query key to the private constant it aliases", async () => {
    // `KEY`'s exported statement is unchanged by an edit of `base`, so the keys module keeps its
    // public contract; the importer's query row still reads the key through the alias.
    const keys = "app/keys.ts";
    const files: Record<string, string> = {
      [keys]: 'const base = "todos";\nexport const KEY = base;\n',
      "app/main.tsx":
        'import { query } from "@solidjs/router";\nimport { KEY } from "./keys";\n' +
        'async function load(): Promise<number> { "use server"; return 1; }\n' +
        "export const item = query(load, KEY);\n" +
        "export function App() { const value = item(); return <p>{value}</p>; }\n",
    };
    const { attempt, cold } = await warmEditAgainstCold(
      files,
      keys,
      files[keys]!.replace('"todos"', '"tasks"'),
    );
    expect(cold.queries.map((row) => row.queryKey)).toEqual([
      { kind: "static-constant", constant: "KEY", value: "tasks" },
    ]);
    expect(attempt.prepared.facts.queries).toEqual(cold.queries);
    expect(nativeFactRowsV1(attempt.prepared.facts.derived)).toEqual(
      nativeFactRowsV1(cold.derived),
    );
  });

  it("follows an exported query key through a module that re-exports the constant under another name", async () => {
    const base = "app/base.ts";
    const files: Record<string, string> = {
      [base]: 'export const base = "todos";\n',
      "app/keys.ts": 'import { base } from "./base";\nexport const KEY = base;\n',
      "app/main.tsx":
        'import { query } from "@solidjs/router";\nimport { KEY } from "./keys";\n' +
        'async function load(): Promise<number> { "use server"; return 1; }\n' +
        "export const item = query(load, KEY);\n" +
        "export function App() { const value = item(); return <p>{value}</p>; }\n",
    };
    const { attempt, cold } = await warmEditAgainstCold(
      files,
      base,
      files[base]!.replace('"todos"', '"tasks"'),
    );
    expect(cold.queries.map((row) => row.queryKey)).toEqual([
      { kind: "static-constant", constant: "KEY", value: "tasks" },
    ]);
    expect(attempt.prepared.facts.queries).toEqual(cold.queries);
    expect(nativeFactRowsV1(attempt.prepared.facts.derived)).toEqual(
      nativeFactRowsV1(cold.derived),
    );
  });
});

describe("restored snapshot reuse", () => {
  it("recovers a revision with source rewrites from its stored normalization, as cold", async () => {
    const viewPath = "app/view.tsx";
    const otherPath = "app/other.ts";
    const view = 'export function View(){ return <main className="p-4">view</main>; }';
    const other = "export function other(): number { return 1; }";
    const initial = await materialFromSource(source([viewPath, view], [otherPath, other]), 0);
    const coldOf = async (material: ColdAcceptedMaterial) =>
      (
        await deriveColdProjectFacts(
          {
            recordStore: { readCatalogRecords: () => new Map() },
            source: material.source,
            assets: material.assets,
            derivationContext: context(),
          },
          new AbortController().signal,
        )
      ).facts;
    const cold = await coldOf(initial);
    // The `className` rewrite is recorded with auto-repair off; the accepted source keeps it.
    expect(cold.derived.rewrites).toEqual([
      { kind: "attribute-alias", rule: "className-to-class", path: viewPath, occurrences: 1 },
    ]);
    await prepareProjectFactAnalysisSnapshotV1(cold);
    const snapshot = projectNormalizationSnapshotV1(
      cold.derived,
      projectFactAnalysisSnapshotV1(cold),
    );
    if (snapshot === undefined) throw new Error("a rewritten project stores no normalization");
    const preparer = createColdProjectRevisionPreparer(provider(initial));
    PARSED_PATHS.length = 0;
    const recovery = await preparer.recover(
      recoveryBasis(initial),
      "accepted-facts-missing",
      new AbortController().signal,
      { restoreNormalization: async () => ({ kind: "loaded", snapshot }) },
    );
    if (recovery.kind !== "recovered") throw new Error(recovery.kind);
    expect(recovery.work.analysisSnapshotsRejected).toBe(0);
    expect(recovery.work.parsedSourceUnits).toBe(0);
    expect(PARSED_PATHS).toEqual([]);
    const restored = recovery.recovered[0]!.facts;
    expect(restored.derived.rewrites).toEqual(cold.derived.rewrites);
    expect(restored.projectFactSnapshotId).toBe(cold.projectFactSnapshotId);
    expect(nativeFactRowsV1(restored.derived)).toEqual(nativeFactRowsV1(cold.derived));
    // A successor of the restored facts keeps the unchanged module's rewrite, as cold derives it.
    const attempt = await preparer.prepare(
      await replaceSourcePathRequest(initial, otherPath, other.replace("return 1", "return 2")),
      new AbortController().signal,
    );
    if (attempt.kind !== "prepared") throw new Error(attempt.kind);
    const oracle = await coldOf(acceptPreparedSuccessor(attempt));
    expect(attempt.prepared.facts.derived.rewrites).toEqual(oracle.derived.rewrites);
    expect(nativeFactRowsV1(attempt.prepared.facts.derived)).toEqual(
      nativeFactRowsV1(oracle.derived),
    );
  });

  it("recovers a head accepted with auto-repair off as accepted under auto-repair, and repairs new edits", async () => {
    const path = "app/view.tsx";
    const view = 'export function View(){ return <main className="p-4">view</main>; }';
    const initial = await materialFromSource(source([path, view]), 0);
    const cold = (
      await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: initial.source,
          assets: initial.assets,
          derivationContext: context(),
        },
        new AbortController().signal,
      )
    ).facts;
    await prepareProjectFactAnalysisSnapshotV1(cold);
    const snapshot = projectNormalizationSnapshotV1(
      cold.derived,
      projectFactAnalysisSnapshotV1(cold),
    )!;
    const recoverWith = async (autoRepair: boolean, options: ColdRecoveryOptionsV1) => {
      const preparer = createColdProjectRevisionPreparer(provider(initial), { autoRepair });
      const recovery = await preparer.recover(
        recoveryBasis(initial),
        "accepted-facts-missing",
        new AbortController().signal,
        options,
      );
      if (recovery.kind !== "recovered") throw new Error(JSON.stringify(recovery));
      return { preparer, work: recovery.work, facts: recovery.recovered[0]!.facts };
    };
    // A recovery rebuild with auto-repair off: the cold facts of the accepted revision.
    const oracle = (await recoverWith(false, { rebuildFacts: true })).facts;
    const recoverUnderAutoRepair = async (options: ColdRecoveryOptionsV1, rebuilt: boolean) => {
      const recovered = await recoverWith(true, options);
      const { facts } = recovered;
      expect(facts.source.manifest.manifestId).toBe(initial.accepted.sourceManifestId);
      expect(facts.normalized.revision.normalizedProjectRevisionId).toBe(
        oracle.normalized.revision.normalizedProjectRevisionId,
      );
      expect(facts.projectFactSnapshotId).toBe(
        rebuilt ? oracle.projectFactSnapshotId : cold.projectFactSnapshotId,
      );
      expect(facts.derived.rewrites).toEqual(oracle.derived.rewrites);
      expect(facts.diagnostics).toEqual(oracle.diagnostics);
      expect(nativeFactRowsV1(facts.derived)).toEqual(nativeFactRowsV1(oracle.derived));
      return recovered;
    };
    // Restored, rebuilt after a stored normal form that does not fit, and rebuilt on request.
    const restored = await recoverUnderAutoRepair(
      { restoreNormalization: async () => ({ kind: "loaded", snapshot }) },
      false,
    );
    expect(restored.work.analysisSnapshotsRejected).toBe(0);
    expect(restored.work.parsedSourceUnits).toBe(0);
    const rejected = await recoverUnderAutoRepair(
      {
        restoreNormalization: async () => ({
          kind: "loaded",
          snapshot: { ...snapshot, units: [] },
        }),
      },
      true,
    );
    expect(rejected.work.analysisSnapshotsRejected).toBe(1);
    expect(rejected.work.parsedSourceUnits).toBeGreaterThan(0);
    await recoverUnderAutoRepair({ rebuildFacts: true }, true);
    // A new change is still repaired.
    const edited = view.replace("view</main>", '<b className="x">view</b></main>');
    const attempt = await restored.preparer.prepare(
      await replaceSourcePathRequest(initial, path, edited),
      new AbortController().signal,
    );
    if (attempt.kind !== "prepared") throw new Error(attempt.kind);
    const bytes = attempt.prepared.facts.source.source.files.find((file) => file.path === path)!;
    expect(new TextDecoder().decode(bytes.bytes)).toBe(edited.replaceAll("className", "class"));
  });

  it("invalidates restored action census when roots are introduced and removed", async () => {
    const path = "app/action.ts";
    const plain = "export function run(): number { return 0; }";
    const managed =
      'import { action, useAction } from "@solidjs/router";\n' +
      "export const save = action(async (value: string) => value);\n" +
      'export function run() { const invoke = useAction(save); invoke("draft"); }';
    const initial = await materialFromSource(source([path, plain]), 0);
    const cold = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: initial.source,
        assets: initial.assets,
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    const snapshotOf = (facts: typeof cold.facts) =>
      projectNormalizationSnapshotV1(facts.derived, projectFactAnalysisSnapshotV1(facts))!;
    const censusInput = (facts: typeof cold.facts) => ({
      sources: Object.freeze(
        facts.derived.files.map((file) =>
          Object.freeze({ path: file.path, source: file.module.source }),
        ),
      ),
      view: nativeFactsViewOfV1(facts),
      project: {
        files: facts.derived.files.map(normalizedSourceFileForDerivedV1),
        autofixCount: 0,
        rewrites: [],
        classDegrades: [],
      },
    });
    const introduced = createColdProjectRevisionPreparer(provider(initial));
    await introduced.recover(
      recoveryBasis(initial),
      "accepted-facts-missing",
      new AbortController().signal,
      { restoreNormalization: async () => ({ kind: "loaded", snapshot: snapshotOf(cold.facts) }) },
    );
    const addition = await introduced.prepare(
      await replaceSourcePathRequest(initial, path, managed),
      new AbortController().signal,
    );
    if (addition.kind !== "prepared") throw new Error(addition.kind);
    const addedCensus = await deriveNativeRouterActionCensus(censusInput(addition.prepared.facts));
    expect(addedCensus.roots).toHaveLength(1);
    expect(addedCensus.uses).toHaveLength(2);
    const accepted = acceptPreparedSuccessor(addition);
    const removed = createColdProjectRevisionPreparer(provider(accepted));
    const recovery = await removed.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
      {
        restoreNormalization: async () => ({
          kind: "loaded",
          snapshot: snapshotOf(addition.prepared.facts),
        }),
      },
    );
    if (recovery.kind !== "recovered") throw new Error(recovery.kind);
    PARSED_PATHS.length = 0;
    expect(
      (await deriveNativeRouterActionCensus(censusInput(recovery.recovered[0]!.facts))).roots,
    ).toHaveLength(1);
    expect(PARSED_PATHS).toEqual([]);
    const removal = await removed.prepare(
      await replaceSourcePathRequest(accepted, path, plain),
      new AbortController().signal,
    );
    if (removal.kind !== "prepared") throw new Error(removal.kind);
    const removedCensus = await deriveNativeRouterActionCensus(censusInput(removal.prepared.facts));
    expect(removedCensus.roots).toEqual([]);
    expect(removedCensus.uses).toEqual([]);
    expect(removedCensus).toEqual(await deriveNativeRouterActionCensus(censusInput(cold.facts)));
  });

  it("restores action transfer analysis through an unrelated literal successor without parsing the action owner", async () => {
    const actionPath = "app/z-action.ts";
    const viewPath = "app/a-view.ts";
    const actionSource =
      'import { action, useAction } from "@solidjs/router";\n' +
      "export const save = action(async (value: string) => value);\n" +
      'export function run() { const invoke = useAction(save); invoke("draft"); }';
    const viewSource = "export function view(): number { return 1; }";
    const initial = await materialFromSource(
      source([actionPath, actionSource], [viewPath, viewSource]),
      0,
    );
    const cold = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: initial.source,
        assets: initial.assets,
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    await prepareProjectFactAnalysisSnapshotV1(cold.facts);
    const snapshot = projectNormalizationSnapshotV1(
      cold.facts.derived,
      projectFactAnalysisSnapshotV1(cold.facts),
    )!;
    const preparer = createColdProjectRevisionPreparer(provider(initial));
    const recovery = await preparer.recover(
      recoveryBasis(initial),
      "accepted-facts-missing",
      new AbortController().signal,
      { restoreNormalization: async () => ({ kind: "loaded", snapshot }) },
    );
    if (recovery.kind !== "recovered") throw new Error(recovery.kind);
    const censusInput = (facts: typeof cold.facts) => ({
      sources: Object.freeze(
        facts.derived.files.map((file) =>
          Object.freeze({ path: file.path, source: file.module.source }),
        ),
      ),
      view: nativeFactsViewOfV1(facts),
      project: {
        files: facts.derived.files.map(normalizedSourceFileForDerivedV1),
        autofixCount: 0,
        rewrites: [],
        classDegrades: [],
      },
    });
    PARSED_PATHS.length = 0;
    const restoredCensus = await deriveNativeRouterActionCensus(
      censusInput(recovery.recovered[0]!.facts),
    );
    expect(PARSED_PATHS).toEqual([]);
    const attempt = await preparer.prepare(
      await replaceSourcePathRequest(initial, viewPath, viewSource.replace("return 1", "return 2")),
      new AbortController().signal,
    );
    if (attempt.kind !== "prepared") throw new Error(attempt.kind);
    const successorCensus = await deriveNativeRouterActionCensus(
      censusInput(attempt.prepared.facts),
    );
    expect(successorCensus).toBe(restoredCensus);
    expect(PARSED_PATHS).not.toContain(actionPath);
    const accepted = acceptPreparedSuccessor(attempt);
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: accepted.source,
        assets: accepted.assets,
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    expect(await deriveNativeRouterActionCensus(censusInput(oracle.facts))).toEqual(
      successorCensus,
    );
    const activeSnapshot = projectNormalizationSnapshotV1(
      attempt.prepared.facts.derived,
      projectFactAnalysisSnapshotV1(attempt.prepared.facts),
    )!;
    const gainingUse = createColdProjectRevisionPreparer(provider(accepted));
    await gainingUse.recover(
      recoveryBasis(accepted),
      "accepted-facts-missing",
      new AbortController().signal,
      { restoreNormalization: async () => ({ kind: "loaded", snapshot: activeSnapshot }) },
    );
    const changed = await gainingUse.prepare(
      await replaceSourcePathRequest(
        accepted,
        viewPath,
        'import { save } from "./z-action"; export function view() { return save("new"); }',
      ),
      new AbortController().signal,
    );
    if (changed.kind !== "prepared") throw new Error(changed.kind);
    const withNewUse = await deriveNativeRouterActionCensus(censusInput(changed.prepared.facts));
    expect(withNewUse).not.toBe(successorCensus);
    expect(withNewUse.uses.some((row) => row.source.path === viewPath)).toBe(true);
    const changedAccepted = acceptPreparedSuccessor(changed);
    const changedOracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: changedAccepted.source,
        assets: changedAccepted.assets,
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    expect(withNewUse).toEqual(
      await deriveNativeRouterActionCensus(censusInput(changedOracle.facts)),
    );
  });

  it.each([
    ["type-only target", "app/types.ts", "export type Label = number;"],
    ["triple-slash target", "app/references.ts", "export type Triple = number;"],
    ["negative import-type activation", "app/missing.ts", "export type Maybe = string;"],
    ["referenced target removal", "app/references.ts", null],
  ] as const)("restores resolution predecessor indexes through %s", async (_label, path, next) => {
    const files = {
      "app/main.ts":
        '/// <reference path="./references.ts" />\n' +
        'import type { Label } from "./types";\nexport type Deferred = import("./missing").Maybe;\n' +
        "export function current(): number { return 1; }",
      "app/types.ts": "export type Label = string;",
      "app/references.ts": "export type Triple = string;",
      "app/stable.ts": "export function stable(): number { return 7; }",
    };
    const initial = await materialFromSource(source(...Object.entries(files)), 0);
    const cold = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: initial.source,
        assets: initial.assets,
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    const snapshot = projectNormalizationSnapshotV1(
      cold.facts.derived,
      projectFactAnalysisSnapshotV1(cold.facts),
    )!;
    const preparer = createColdProjectRevisionPreparer(provider(initial));
    PARSED_PATHS.length = 0;
    PREPROCESSED_SOURCES.length = 0;
    const recovery = await preparer.recover(
      recoveryBasis(initial),
      "accepted-facts-missing",
      new AbortController().signal,
      { restoreNormalization: async () => ({ kind: "loaded", snapshot }) },
    );
    expect(recovery.kind).toBe("recovered");
    expect(PARSED_PATHS).toEqual([]);
    expect(PREPROCESSED_SOURCES).toEqual([]);
    const template = await replaceSourcePathRequest(initial, "app/main.ts", files["app/main.ts"]);
    if (template.kind !== "project-source" || template.change.kind !== "source-change")
      throw new Error("source template missing");
    const prior = initial.source.files.find((file) => file.path === path);
    const change =
      prior === undefined
        ? { operation: "create-source-unit", path, source: E.encode(next!) }
        : next === null
          ? {
              operation: "remove-source-unit",
              path,
              expectedContentHash: await sourceContentHash(prior.bytes),
            }
          : {
              operation: "replace-source-unit",
              path,
              expectedContentHash: await sourceContentHash(prior.bytes),
              source: E.encode(next),
            };
    const attempt = await preparer.prepare(
      {
        ...template,
        change: { ...template.change, changes: [change] },
      } as unknown as PreparationRequest,
      new AbortController().signal,
    );
    if (attempt.kind !== "prepared")
      throw new Error(
        `${attempt.kind} ${JSON.stringify("diagnostics" in attempt ? attempt.diagnostics : {})}`,
      );
    expect(attempt.work.mode).toBe("warm");
    expect(attempt.work.resolution.resolutionFallbacks).toBe(0);
    expect(PARSED_PATHS).not.toContain("app/stable.ts");
    expect(PREPROCESSED_SOURCES).toEqual([]);
    const accepted = acceptPreparedSuccessor(attempt);
    const oracle = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: accepted.source,
        assets: accepted.assets,
        derivationContext: context(),
        changedSourcePaths: [path],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expect(attempt.prepared.facts.resolutions).toEqual(oracle.facts.resolutions);
    expect(attempt.prepared.facts.dependencies).toEqual(oracle.facts.dependencies);
    expect(attempt.prepared.facts.diagnostics).toEqual(oracle.facts.diagnostics);
    const importer = attempt.prepared.facts.semanticUnits.find(
      (unit) => unit.path === "app/main.ts",
    )!;
    const coldImporter = oracle.facts.semanticUnits.find((unit) => unit.path === "app/main.ts")!;
    expect(importer.reuseKey).toEqual(coldImporter.reuseKey);
    expect(importer.resolutionFactIds).toEqual(coldImporter.resolutionFactIds);
    for (const key of [
      "readSetRoot",
      "diagnosticRoot",
      "queryUseSiteRoot",
      "routerActionUseSiteRoot",
    ] as const) {
      expect(attempt.prepared.facts.roots[key], key).toBe(oracle.facts.roots[key]);
    }
    expect(attempt.prepared.facts.normalized.revision.normalizedProjectRevisionId).toBe(
      oracle.facts.normalized.revision.normalizedProjectRevisionId,
    );
  });

  it("retains an unchanged importer's encoding across a restored warm successor", async () => {
    const caller = "app/main.ts";
    const target = "app/value.ts";
    const callerSource =
      'import { value } from "./value"; export function current(): number { return value(); }';
    const targetSource = "export function value(): number { return 1; }";
    const initial = await materialFromSource(
      source([caller, callerSource], [target, targetSource]),
      0,
    );
    const cold = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: initial.source,
        assets: initial.assets,
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    const snapshot = projectNormalizationSnapshotV1(
      cold.facts.derived,
      projectFactAnalysisSnapshotV1(cold.facts),
    )!;
    const advancing = advancingProvider(initial);
    const preparer = createColdProjectRevisionPreparer(advancing);
    PARSED_PATHS.length = 0;
    PREPROCESSED_SOURCES.length = 0;
    const recovery = await preparer.recover(
      recoveryBasis(initial),
      "accepted-facts-missing",
      new AbortController().signal,
      {
        restoreNormalization: async () => ({ kind: "loaded", snapshot }),
      },
    );
    if (recovery.kind !== "recovered") throw new Error(`recovery: ${recovery.kind}`);
    expect(PARSED_PATHS).toEqual([]);
    expect(PREPROCESSED_SOURCES).toEqual([]);
    const callerRows = (facts: ColdFactSnapshot) =>
      (nativeFactRowsV1(facts.derived) as { modules: Record<string, unknown> }).modules[caller];
    const before = callerRows(recovery.recovered[0]!.facts);
    const first = await preparer.prepare(
      await replaceSourcePathRequest(initial, target, targetSource.replace("return 1", "return 2")),
      new AbortController().signal,
    );
    if (first.kind !== "prepared") throw new Error(`successor: ${first.kind}`);
    expect(first.work.mode).toBe("warm");
    expect(PARSED_PATHS).not.toContain(caller);
    expect(PREPROCESSED_SOURCES).toEqual([]);
    const firstAnalysis = projectFactAnalysisSnapshotV1(first.prepared.facts);
    expect(firstAnalysis.units[0]).toBe(snapshot.analysis!.units[0]);
    expect(firstAnalysis.units[1]).not.toBe(snapshot.analysis!.units[1]);
    // The caller's native rows name the callee by key, so a callee edit leaves them equal.
    expect(callerRows(first.prepared.facts)).toEqual(before);

    const accepted = acceptPreparedSuccessor(first);
    advancing.advance(accepted);
    preparer.retainAccepted(first.prepared, accepted.accepted);
    const second = await preparer.prepare(
      await replaceSourcePathRequest(
        accepted,
        target,
        targetSource.replace("return 1", "return 20"),
      ),
      new AbortController().signal,
    );
    if (second.kind !== "prepared") throw new Error(`rebound successor: ${second.kind}`);
    expect(second.work.mode).toBe("warm");
    // Lengthening the callee shifts its spans, not the key the caller's rows name.
    expect(callerRows(second.prepared.facts)).toEqual(before);
    expect(second.prepared.facts.diagnostics).toBe(first.prepared.facts.diagnostics);
    const global = globalThis as { __karstWorkSinkV1?: WorkSinkV1 };
    const priorSink = global.__karstWorkSinkV1;
    let diagnosticParts = 0;
    global.__karstWorkSinkV1 = {
      count(name, amount) {
        if (name === "service.analysis-snapshot.parts.diagnosticOwners.encoded")
          diagnosticParts += amount;
      },
      span() {},
      mark() {},
    };
    try {
      const secondAnalysis = projectFactAnalysisSnapshotV1(second.prepared.facts);
      expect(secondAnalysis.units[0]).toBe(firstAnalysis.units[0]);
      // An actual warm edit with no diagnostics retains every owner's rows; just the index assembles.
      expect(diagnosticParts).toBe(1);
    } finally {
      if (priorSink === undefined) delete global.__karstWorkSinkV1;
      else global.__karstWorkSinkV1 = priorSink;
    }
  });

  it("keys same-bucket read-set leaves by path across a restored add and delete", async () => {
    // Two paths whose hashed read-set key shares both bucket nibbles: only the path leaf key
    // keeps them apart.
    const buckets = new Map<string, string>();
    let pair: readonly [string, string] | undefined;
    for (let at = 0; pair === undefined; at += 1) {
      const path = `app/bucket${at}.ts`;
      const bucket = hashCanonicalId("b3:", E.encode(path)).slice(3, 5);
      const prior = buckets.get(bucket);
      if (prior === undefined) buckets.set(bucket, path);
      else pair = [prior, path];
    }
    const [kept, removed] = pair!;
    const initial = await materialFromSource(
      source(["app/main.ts", "export function current(): number { return 1; }"]),
      0,
    );
    const restore = async (
      material: ColdAcceptedMaterial,
      facts: ColdFactSnapshot,
      loads: readonly ColdAcceptedMaterial[],
    ) => {
      const snapshot = projectNormalizationSnapshotV1(
        facts.derived,
        projectFactAnalysisSnapshotV1(facts),
      )!;
      const preparer = createColdProjectRevisionPreparer(provider(material, loads));
      const recovery = await preparer.recover(
        recoveryBasis(material),
        "accepted-facts-missing",
        new AbortController().signal,
        { restoreNormalization: async () => ({ kind: "loaded", snapshot }) },
      );
      expect(recovery.kind).toBe("recovered");
      return preparer;
    };
    const expectColdOracle = async (attempt: PreparedAttempt, changed: readonly string[]) => {
      const accepted = acceptPreparedSuccessor(attempt);
      const oracle = await deriveColdProjectFacts(
        {
          recordStore: { readCatalogRecords: () => new Map() },
          source: accepted.source,
          assets: accepted.assets,
          derivationContext: context(),
          changedSourcePaths: changed,
          changedAssetPaths: [],
        },
        new AbortController().signal,
      );
      expect(attempt.prepared.facts.roots.readSetRoot).toBe(oracle.facts.roots.readSetRoot);
      expect(attempt.prepared.facts.projectFactSnapshotId).toBe(oracle.facts.projectFactSnapshotId);
      return accepted;
    };
    const cold = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: initial.source,
        assets: initial.assets,
        derivationContext: context(),
      },
      new AbortController().signal,
    );
    const change = async (
      material: ColdAcceptedMaterial,
      changes: readonly Record<string, unknown>[],
    ): Promise<PreparationRequest> => {
      const template = await replaceSourcePathRequest(
        material,
        "app/main.ts",
        "export function current(): number { return 1; }",
      );
      if (template.kind !== "project-source" || template.change.kind !== "source-change")
        throw new Error("source template missing");
      return {
        ...template,
        change: { ...template.change, changes },
      } as unknown as PreparationRequest;
    };
    const added = await (
      await restore(initial, cold.facts, [initial])
    ).prepare(
      await change(
        initial,
        [kept, removed].map((path) => ({
          operation: "create-source-unit",
          path,
          source: E.encode(`export const value = ${JSON.stringify(path)};`),
        })),
      ),
      new AbortController().signal,
    );
    if (added.kind !== "prepared") throw new Error(`add: ${added.kind}`);
    expect(added.work.mode).toBe("warm");
    const withBoth = await expectColdOracle(added, [kept, removed]);

    const removing = await (
      await restore(withBoth, added.prepared.facts, [initial, withBoth])
    ).prepare(
      await change(withBoth, [
        {
          operation: "remove-source-unit",
          path: removed,
          expectedContentHash: await sourceContentHash(
            withBoth.source.files.find((file) => file.path === removed)!.bytes,
          ),
        },
      ]),
      new AbortController().signal,
    );
    if (removing.kind !== "prepared") throw new Error(`delete: ${removing.kind}`);
    expect(removing.work.mode).toBe("warm");
    await expectColdOracle(removing, [removed]);
  });
});
