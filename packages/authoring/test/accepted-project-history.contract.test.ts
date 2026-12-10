// SLOW_TESTS: SQLite acceptance/restart and evidence verification, style preparation and large trees.
import { afterEach, describe, expect, it, vi } from "vitest";
import { nodeBackedBrowserHistoryDatabase } from "@karst/os/testing";
import {
  COLD_STYLE_LIMITS_ID,
  createColdStyleProvider,
  type AcceptedColdStyleMaterialV1,
  type ColdStyleCompileRequest,
  type ColdStyleCorpusV1,
  type PreparedColdStyleV1,
} from "@karst/style-engine/cold-style-provider";
import {
  acceptedStyleStateV1,
  encodeAcceptedStyleStateV1,
  encodeFinalStyleArtifactV1,
  encodeFinalStyleCompileInputV2,
  encodeFinalStyleEvidenceV2,
  encodeFinalStyleSafetyCertificateV1,
  encodeStyleAccumulatorEpochV1,
  encodeStyleCandidateAccumulatorV1,
  encodeStyledProjectProjectionV3,
  finalStyleArtifactV1,
  finalStyleCompileInputV2,
  finalStyleCssV1,
  finalStyleEmittedAssetManifestV1,
  finalStyleEvidenceV2,
  finalStyleSafetyCertificateV1,
  styleAccumulatorEpochV1,
  styleCandidateAccumulatorV1,
  styledProjectProjectionV3,
} from "@karst/style-engine/final-style-codecs";
import {
  buildNormalizedProjectTreeV2,
  derivedProjectManifestV2,
  exportedValueNamesV1,
  normalizedProjectRevisionV2,
  normalizedProjectRootIdV2,
  normalizeProjectModulesSync,
  sourceContentHash,
} from "@karst/nf-transform";
import {
  sourceCompleteAcceptedTransitionV3,
  certifiedSourceTargetV1,
  acceptedProjectCorrespondence,
  authoredSiteRoster,
  bindContentIdToBytes,
  bindNfRecordClosure,
  deriveAuthoredSiteCorrespondence,
  encodeAcceptedProjectCorrespondence,
  encodeProjectCorrespondencePartV1,
  readProjectCorrespondenceRowsV1,
  readProjectCorrespondencePartRowsV1,
  buildCanonicalProjectSource,
  projectSourceContentId,
  nfRecordIdOf,
  nfUnitIdOf,
  type AuthoredSiteRoster,
  type DeclarationCorrespondence,
} from "@karst/atlas";
import { encodeNfRecordWithPartsV1, type NfRecordV1, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
const hashProbe = vi.hoisted(() => ({
  prefixes: [] as string[],
  ids: [] as string[],
  /** `aho1_b3:` hashes of an `artifact` object's whole envelope. */
  artifactEnvelopes: 0,
}));
vi.mock("@karst/crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@karst/crypto")>();
  const artifactHead = Buffer.concat([
    Buffer.from("accepted-history-object-v2\0"),
    Buffer.of(0, 0, 0, 8),
    Buffer.from("artifact"),
  ]);
  return {
    ...actual,
    hashCanonicalId(prefix: string, bytes: Uint8Array) {
      if (prefix === "aho1_b3:" && artifactHead.equals(bytes.subarray(0, artifactHead.byteLength)))
        hashProbe.artifactEnvelopes += 1;
      hashProbe.prefixes.push(prefix);
      const id = actual.hashCanonicalId(prefix, bytes);
      hashProbe.ids.push(id);
      return id;
    },
  };
});
const sourceHashProbe = vi.hoisted(() => ({ texts: [] as string[] }));
vi.mock("@karst/nf-transform/project-correspondence", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@karst/nf-transform/project-correspondence")>();
  return {
    ...actual,
    sourceContentHash(bytes: Uint8Array) {
      sourceHashProbe.texts.push(new TextDecoder().decode(bytes));
      return actual.sourceContentHash(bytes);
    },
  };
});
const nfDecodeProbe = vi.hoisted(() => ({ ids: [] as string[] }));
const correspondencePartEncodeProbe = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock("../src/accepted-project-history/objects.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/accepted-project-history/objects.js")>();
  return {
    ...actual,
    encodeDurableProgramObject(input: Parameters<typeof actual.encodeDurableProgramObject>[0]) {
      if (input.family === "project-correspondence-part")
        correspondencePartEncodeProbe.ids.push(input.value.partId);
      return actual.encodeDurableProgramObject(input);
    },
  };
});
vi.mock("@karst/nf-core/retained-module", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@karst/nf-core/retained-module")>();
  return {
    ...actual,
    decodeRetainedNfModule(bytes: Uint8Array, expectedNfId: string) {
      nfDecodeProbe.ids.push(expectedNfId);
      return actual.decodeRetainedNfModule(bytes, expectedNfId);
    },
  };
});
import { canonicalBytewiseCompare, hashCanonicalId } from "@karst/crypto";
import { PROJECT_ASSET_LIMITS_V2 } from "@karst/nf-transform/project-asset-roster";
import { encodeRetainedNfModule } from "@karst/nf-core/retained-module";
import { encodeRetainedStylesheet } from "@karst/style-engine/stylesheet-identity";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";

import {
  createFinalAcceptedHistoryWalEntryV3,
  decodeFinalAcceptedHistoryWalEntryV3,
  encodeFinalAcceptedHistoryWalEntryV3,
} from "../src/accepted-project-history/codec.js";
import {
  createAcceptedProjectHistory,
  type LoadedAcceptedProjectMaterialV2,
  type ProspectiveAcceptedRevisionV1,
} from "../src/accepted-project-history/history.js";
import {
  registeredNormalizedPublicationTreeV1,
  registerNormalizedPublicationTreeV1,
} from "../src/normalized-project-tree.js";
import { registeredNormalizedPublication } from "./accepted-project-history-fixture.js";
import { deriveAuthenticatedAuthoredSiteRoster } from "../src/authored-site-occurrences.js";
import { mintVerifiedAcceptedAuthoredSiteAttemptV1 } from "../src/accepted-authored-site-attempt.js";
import {
  bindNormalizedSourceFileForDerivedV1,
  type DerivedProject,
} from "../src/project-derive.js";
import {
  verifyAcceptedHistoryEvidence,
  verifyAcceptedUserHistoryEvidence,
} from "../src/accepted-project-history/read-only.js";
import { openAcceptedProjectHistoryReadOnlyInternal } from "../src/accepted-project-history/read-only-internal.js";
import {
  ownedSqliteAcceptedHistoryObjectValue,
  SqliteAcceptedHistoryStore,
  sqliteAcceptedHistoryDurableObject,
  sqliteAcceptedHistoryObject,
  type SqliteAcceptedHistoryCommitInput,
  type SqliteAcceptedHistoryAcceptance,
} from "../src/accepted-project-history/sqlite-store.js";
import {
  acceptedHistoryObjectEnvelopeBytesV1,
  decodeAcceptedHistoryObject,
  encodeDurableProgramObject,
} from "../src/accepted-project-history/objects.js";
import { projectStylePublicationV1 } from "../src/project-style-publication.js";
import {
  acceptedAdmissionProofV3,
  admissionAssessmentV2,
  buildProjectAssetTreeV1,
  derivationAuthorityV1,
  encodeAcceptedProjectRevisionV3,
  encodePreparedRevisionV3,
  preparedRevisionV3,
  prospectiveAcceptedOccurrenceRequestV2,
  projectAssetManifestV1,
  projectAssetRootIdV1,
  projectDeliveryIntentV4,
  resolvedDerivationContextV1,
  decodeProspectiveAcceptedOccurrenceRequestV2,
  encodeProspectiveAcceptedOccurrenceRequestV2,
} from "../src/project-revision-codecs.js";
import { saveHistoryObjectRefusalV1 } from "../src/save-history-objects.js";
import {
  canonicalCompleteProjectAssetsV1,
  canonicalProjectContentAcknowledgement,
  savedWorkspaceContentIdV2,
  savedProjectAssetV1,
  observeProjectAssetHashing,
  projectAssetContentIdV1,
  type CompleteCanonicalProjectAssetsV1,
} from "../src/project-preparation-foundation.js";
import { immutableByteRecordHolds } from "../src/project-preparation-codec-internal.js";
import type {
  DerivationAuthorityKindV1,
  DerivationAuthorityV1,
  AcceptedProjectRevisionV3,
} from "../src/project-revision-values.js";
import type { CompleteCanonicalProjectSourceV1 } from "@karst/atlas";

const hex = (value: number): string => value.toString(16).padStart(2, "0").repeat(16);
const b3 = (value: number): `b3:${string}` => `b3:${hex(value)}`;
const source = {
  revision: 1 as const,
  files: [],
} satisfies CompleteCanonicalProjectSourceV1;
const assets = {
  revision: 1 as const,
  assets: [],
} satisfies CompleteCanonicalProjectAssetsV1;

const historyRoots: string[] = [];
const historyStores = new Set<SqliteAcceptedHistoryStore>();
const historyStoreRoots = new WeakMap<SqliteAcceptedHistoryStore, string>();
const fixtureRostersByAcceptedRevision = new Map<
  `apr2_b3:${string}`,
  ReturnType<typeof deriveAuthenticatedAuthoredSiteRoster>
>();

function sqliteStore(
  input: {
    readonly sessionId?: string;
    readonly walEpoch?: string;
    readonly mode?: "offline" | "serving";
  } = {},
): SqliteAcceptedHistoryStore {
  const parent = mkdtempSync(join(tmpdir(), "karst-history-contract-"));
  const root = join(parent, "history");
  const store = SqliteAcceptedHistoryStore.create(root, {
    sessionId: input.sessionId ?? "history-v2",
    walEpoch: input.walEpoch ?? "epoch",
    mode: input.mode ?? "offline",
  });
  historyRoots.push(parent);
  historyStores.add(store);
  historyStoreRoots.set(store, root);
  return store;
}

/** A store on the browser SQLite adapter whose next matching write the browser quota refuses. */
function browserStore(mode: "offline" | "serving" = "offline"): {
  readonly store: SqliteAcceptedHistoryStore;
  readonly database: ReturnType<typeof nodeBackedBrowserHistoryDatabase>["database"];
  readonly failNext: (matches: (sql: string) => boolean) => void;
} {
  const parent = mkdtempSync(join(tmpdir(), "karst-history-contract-browser-"));
  const browser = nodeBackedBrowserHistoryDatabase();
  const root = join(parent, "history");
  const store = SqliteAcceptedHistoryStore.create(
    root,
    { sessionId: "history-v2", walEpoch: "epoch", mode },
    browser.database,
  );
  historyRoots.push(parent);
  historyStores.add(store);
  historyStoreRoots.set(store, root);
  return {
    store,
    database: browser.database,
    failNext: (matches) => browser.failNext(matches),
  };
}

/** The acceptance's own COMMIT; earlier read transactions also COMMIT. */
function acceptanceCommit(): (sql: string) => boolean {
  let written = false;
  return (sql) => {
    written ||= sql.startsWith("UPDATE store_meta SET current_sequence");
    return written && sql === "COMMIT";
  };
}

/**
 * Runs `around` in place of each acceptance COMMIT of `store`; `commit` runs the real one on the
 * input it is given.
 */
function interceptCommits(
  store: SqliteAcceptedHistoryStore,
  around: (
    input: SqliteAcceptedHistoryCommitInput,
    commit: (input: SqliteAcceptedHistoryCommitInput) => SqliteAcceptedHistoryAcceptance,
  ) => SqliteAcceptedHistoryAcceptance,
): void {
  const commitAcceptance = store.commitAcceptance.bind(store);
  store.commitAcceptance = (input, issued) =>
    around(input, (next) => commitAcceptance(next, issued));
}

const ACCEPTED_HISTORY_QUOTA = {
  code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
  fault: "user",
  repair: { id: "free-browser-storage", params: { component: "accepted-history" } },
};

function historyRoot(store: SqliteAcceptedHistoryStore): string {
  const root = historyStoreRoots.get(store);
  if (root === undefined) throw new Error("history store root is unavailable");
  return root;
}

function reopenStore(store: SqliteAcceptedHistoryStore): SqliteAcceptedHistoryStore {
  const root = historyRoot(store);
  store.close();
  historyStores.delete(store);
  const reopened = SqliteAcceptedHistoryStore.open(root);
  historyStores.add(reopened);
  historyStoreRoots.set(reopened, root);
  return reopened;
}

afterEach(() => {
  for (const store of historyStores) store.close();
  historyStores.clear();
  fixtureRostersByAcceptedRevision.clear();
  for (const root of historyRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function context() {
  const authority = <K extends DerivationAuthorityKindV1>(
    kind: K,
    value: number,
  ): DerivationAuthorityV1<K> =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [{ revision: 1, name: kind, version: "1", bytes: Uint8Array.of(value) }],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    parserCompiler: authority("parser-compiler", 1),
    catalogContracts: authority("catalog-contracts", 2),
    importResolution: authority("import-resolution", 4),
    correspondenceImpact: authority("correspondence-impact", 5),
    claimExtraction: authority("claim-extraction", 6),
    authorityInputDerivation: authority("authority-input-derivation", 7),
    preparationAlgorithm: authority("preparation-algorithm", 8),
  });
}

function normalizedFixture(
  completeSource: CompleteCanonicalProjectSourceV1,
  completeAssets: CompleteCanonicalProjectAssetsV1,
) {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const normalizedModules = normalizeProjectModulesSync(
    completeSource.files
      .filter((file) => file.kind === "module")
      .map((file) => ({ path: file.path, source: decoder.decode(file.bytes) })),
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const sourceByPath = new Map(
    completeSource.files
      .filter((file) => file.kind === "module")
      .map((file) => [file.path, decoder.decode(file.bytes)] as const),
  );
  const authoredSiteFiles = normalizedModules.files.map((normalized) => {
    const derived = {
      path: normalized.path,
      module: {
        nf: normalized.nf,
        source: sourceByPath.get(normalized.path)!,
      },
      imports: normalized.imports,
    } as unknown as DerivedProject["files"][number];
    bindNormalizedSourceFileForDerivedV1(normalized, derived);
    return derived;
  });
  const material = new Map<
    string,
    { kind: "module" | "stylesheet"; id: `b3:${string}`; bytes: Uint8Array }
  >();
  const leaves = completeSource.files.map((file) => {
    if (file.kind === "module") {
      const normalized = normalizedModules.files.find((row) => row.path === file.path);
      if (normalized === undefined)
        throw new Error(`missing normalized fixture module ${file.path}`);
      material.set(normalized.nf.id, {
        kind: "module",
        id: normalized.nf.id as `b3:${string}`,
        bytes: encodeRetainedNfModule(normalized.nf),
      });
      return {
        kind: "module" as const,
        path: file.path,
        nfId: normalized.nf.id as `b3:${string}`,
        imports: [],
        exports: [...new Set(exportedValueNamesV1(normalized.nf))].sort(),
      };
    }
    const bytes = encodeRetainedStylesheet({
      canonicalCss: new TextDecoder().decode(file.bytes),
      imports: [],
    });
    const id = hashCanonicalId("b3:", bytes) as `b3:${string}`;
    material.set(id, { kind: "stylesheet", id, bytes });
    return { kind: "stylesheet" as const, path: file.path, normalizedId: id };
  });
  const assetLeaves = completeAssets.assets.map((asset) => {
    const saved = savedProjectAssetV1(asset.path, asset.bytes);
    return {
      kind: "asset" as const,
      path: saved.path,
      contentId: saved.contentId,
      byteLength: saved.byteLength,
      mimeType: saved.mimeType,
    };
  });
  const tree = buildNormalizedProjectTreeV2([...leaves, ...assetLeaves]);
  const normalized = normalizedProjectRevisionV2({
    revision: 2,
    normalizationRevision: "nf/2",
    identityCodecRevision: "normalized-project-persistent/3",
    leafCount: leaves.length + assetLeaves.length,
    root: tree.root === null ? null : normalizedProjectRootIdV2(tree.root),
  });
  return {
    normalized,
    manifest: derivedProjectManifestV2(normalized),
    normalizedNodes: tree.nodes,
    normalizedMaterial: [...material.values()],
    authoredSiteProject: { files: authoredSiteFiles },
  };
}

function setup(
  store: SqliteAcceptedHistoryStore = sqliteStore(),
  completeSource: CompleteCanonicalProjectSourceV1 = source,
  completeAssets: CompleteCanonicalProjectAssetsV1 = assets,
  normalizedInput?: {
    readonly revision: ReturnType<typeof normalizedProjectRevisionV2>;
    readonly manifest: ReturnType<typeof derivedProjectManifestV2>;
    readonly nodes: readonly ReturnType<typeof buildNormalizedProjectTreeV2>["nodes"][number][];
    readonly material?: ReturnType<typeof normalizedFixture>["normalizedMaterial"];
  },
  historyOptions: Omit<Parameters<typeof createAcceptedProjectHistory>[0], "store"> = {},
) {
  const fixture = normalizedFixture(completeSource, completeAssets);
  const normalized = normalizedInput?.revision ?? fixture.normalized;
  const manifest = normalizedInput?.manifest ?? fixture.manifest;
  const normalizedNodes = normalizedInput?.nodes ?? fixture.normalizedNodes;
  const normalizedMaterial = normalizedInput?.material ?? fixture.normalizedMaterial;
  const history = createAcceptedProjectHistory({ store, ...historyOptions });
  const request = prospectiveAcceptedOccurrenceRequestV2({
    revision: 2,
    kind: "opening",
    source: completeSource,
    assets: completeAssets,
    normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
    headProjectId: normalized.normalizedProjectRevisionId,
  });
  return {
    normalized,
    manifest,
    normalizedNodes,
    normalizedMaterial,
    authoredSiteProject: fixture.authoredSiteProject,
    store,
    history,
    request,
  };
}

/**
 * Accepted history carries every module whose bytes the transition kept. A delta names only changed
 * paths (it refuses no-op mutations), so the fixture's carried modules are those on both rosters
 * that no mutation names. Modules without rows do not affect the matcher.
 */
function fixtureCarriedModulePaths(
  occurrenceRequest: ReturnType<typeof prospectiveAcceptedOccurrenceRequestV2>,
  previousRoster: AuthoredSiteRoster,
  nextRoster: AuthoredSiteRoster,
): readonly string[] {
  if (occurrenceRequest.kind !== "successor") return [];
  const mutated = new Set(occurrenceRequest.sourceDelta.mutations.map((mutation) => mutation.path));
  const modulePaths = (roster: AuthoredSiteRoster) =>
    new Set(
      roster.rows.map((row) =>
        row.ref.container.kind === "module"
          ? row.ref.container.modulePath
          : row.ref.container.declaration.modulePath,
      ),
    );
  const before = modulePaths(previousRoster);
  return [...modulePaths(nextRoster)]
    .filter((path) => before.has(path) && !mutated.has(path))
    .sort(canonicalBytewiseCompare);
}

function acceptedMaterial(
  state: ReturnType<typeof setup>,
  occurrenceRequest: ReturnType<typeof prospectiveAcceptedOccurrenceRequestV2>,
  occurrence: Awaited<ReturnType<ReturnType<typeof setup>["history"]["projectOccurrence"]>> & {
    kind: "projected";
  },
  correspondenceId?: `pci1_b3:${string}`,
  style?: ReturnType<typeof styleMaterial> | ReturnType<typeof authenticStyleMaterial>,
  correspondenceRows: readonly DeclarationCorrespondence[] = [],
  configuration = context().admissionConfiguration,
) {
  const facts = Object.fromEntries(
    [
      "projectFactSnapshotId",
      "changedSeedRoot",
      "affectedClosureRoot",
      "readSetRoot",
      "impactReportId",
      "diagnosticRoot",
      "queryUseSiteRoot",
      "routerActionUseSiteRoot",
    ].map((key, index) => [key, b3(70 + index)]),
  );
  const opening = occurrenceRequest.kind === "opening";
  const nextRoster = deriveAuthenticatedAuthoredSiteRoster(
    state.authoredSiteProject,
    occurrence.occurrence.head,
  );
  fixtureRostersByAcceptedRevision.set(occurrence.occurrence.acceptedRevisionId, nextRoster);
  const previousRoster =
    occurrence.occurrence.kind === "successor"
      ? (fixtureRostersByAcceptedRevision.get(occurrence.occurrence.from.acceptedRevisionId) ??
        deriveAuthenticatedAuthoredSiteRoster(
          state.authoredSiteProject,
          occurrence.occurrence.from.head,
        ))
      : undefined;
  const correspondence =
    occurrence.occurrence.kind === "opening"
      ? undefined
      : acceptedProjectCorrespondence({
          fromHead: occurrence.occurrence.from.head,
          toHead: occurrence.occurrence.head,
          previousRosterId: previousRoster!.rosterId,
          nextRosterId: nextRoster.rosterId,
          declarations: correspondenceRows,
          authoredSites: deriveAuthoredSiteCorrespondence({
            previousRoster: previousRoster!,
            nextRoster,
            declarations: correspondenceRows,
            declarationCandidates: [],
            carriedModulePaths: fixtureCarriedModulePaths(
              occurrenceRequest,
              previousRoster!,
              nextRoster,
            ),
            evidence: [],
          }).rows,
        });
  correspondenceId = correspondence?.correspondenceId;
  const { id: _contextId, ...contextInputs } = context();
  const selectedContext = resolvedDerivationContextV1({
    ...contextInputs,
    admissionConfiguration: configuration,
  });
  const prepared = preparedRevisionV3({
    revision: 3,
    admissionConfiguration: selectedContext.admissionConfiguration,
    derivationContextId: selectedContext.id,
    input: opening
      ? { kind: "opening" }
      : {
          kind: "project-change",
          changeKind: "source-change",
          changeId: b3(101),
        },
    occurrenceRequest,
    normalizedProject: state.normalized,
    derivedManifest: state.manifest,
    correspondence: opening
      ? { kind: "opening" }
      : { kind: "successor", correspondenceId: correspondenceId! },
    ...(style === undefined ? {} : { style: style.binding }),
    semanticFacts: facts as never,
  });
  const assessment = admissionAssessmentV2({
    revision: 2,
    preparedId: prepared.preparedId,
    occurrence: occurrence.occurrence,
    policy: { revision: 1, gateRuleEpoch: "gate/1", policyContextId: b3(90) },
    outcome: "allow",
    diagnostics: [],
  } as never);
  if (assessment.outcome !== "allow") throw new Error("expected allow");
  const admission = acceptedAdmissionProofV3({
    revision: 3,
    preparedRevisionId: prepared.preparedId,
    assessment: {
      kind: "admission-assessment",
      admissionAssessmentId: assessment.assessmentId,
    },
  });
  const authoredSites =
    correspondence === undefined
      ? { kind: "opening" as const, roster: nextRoster }
      : {
          kind: "successor" as const,
          previousRoster: previousRoster!,
          nextRoster,
          declarations: correspondenceRows,
          declarationCandidates: [],
          retainedEvidence: [],
          correspondence,
        };
  const authoredSiteAttempt = mintVerifiedAcceptedAuthoredSiteAttemptV1(
    prepared,
    occurrence.occurrence,
    authoredSites,
    correspondence === undefined
      ? { rosterId: nextRoster.rosterId }
      : { rosterId: nextRoster.rosterId, correspondenceId: correspondence.correspondenceId },
  );
  return {
    occurrenceRequest,
    occurrence: occurrence.occurrence,
    prepared,
    normalized: registeredNormalizedPublication({
      revision: state.normalized,
      manifest: state.manifest,
      nodes: state.normalizedNodes,
      material: state.normalizedMaterial,
    }),
    assessment,
    admission,
    artifactAuthority: {
      clientArtifactAuthorityId: `b3:${"c1".repeat(16)}` as const,
      serverArtifactAuthorityId: `b3:${"5e".repeat(16)}` as const,
    },
    authoredSites,
    authoredSiteAttempt,
    sidecars: [],
    origin: opening ? ("opening" as const) : ("agent" as const),
    ...(style === undefined ? {} : { stylePublication: style.publication }),
  };
}

function sourceTargetFor(
  material: ReturnType<typeof acceptedMaterial>,
  previous?: AcceptedProjectRevisionV3,
) {
  const authoredSites = material.authoredSites;
  const transition = sourceCompleteAcceptedTransitionV3(
    material.occurrence.kind === "opening"
      ? {
          revision: 3,
          kind: "opening",
          from: null,
          to: {
            head: material.occurrence.head,
            sourceManifestId: material.occurrence.sourceManifestId,
            projectAssetManifestId: material.occurrence.projectAssetManifestId,
            normalizedProjectRevisionId: material.occurrence.normalizedProjectRevisionId,
            acceptedRevisionId: material.occurrence.acceptedRevisionId,
          },
        }
      : {
          revision: 3,
          kind: "successor",
          from: {
            head: previous!.head,
            sourceManifestId: previous!.sourceManifestId,
            projectAssetManifestId: previous!.projectAssetManifestId,
            normalizedProjectRevisionId: previous!.normalizedProjectRevisionId,
            acceptedRevisionId: previous!.acceptedRevisionId,
          },
          to: {
            head: material.occurrence.head,
            sourceManifestId: material.occurrence.sourceManifestId,
            projectAssetManifestId: material.occurrence.projectAssetManifestId,
            normalizedProjectRevisionId: material.occurrence.normalizedProjectRevisionId,
            acceptedRevisionId: material.occurrence.acceptedRevisionId,
          },
          correspondenceId:
            authoredSites.kind === "successor"
              ? authoredSites.correspondence.correspondenceId
              : (() => {
                  throw new Error("successor authored sites are missing");
                })(),
        },
  );
  const roster = authoredSites.kind === "opening" ? authoredSites.roster : authoredSites.nextRoster;
  return certifiedSourceTargetV1({
    revision: 1,
    head: material.occurrence.head,
    acceptedRevisionId: material.occurrence.acceptedRevisionId,
    acceptedTransitionId: transition.transitionId,
    rosterId: roster.rosterId,
    ...(transition.kind === "successor" ? { correspondenceId: transition.correspondenceId } : {}),
  });
}

function styleMaterial(
  normalizedProjectRevisionId: `npr2_b3:${string}`,
  seed = 0,
  acceptedAccumulatorId: `sca1_b3:${string}` | null = null,
) {
  const id = (value: number) => b3(value + seed * 20);
  const epoch = styleAccumulatorEpochV1({
    revision: 1,
    selectedCssGraphId: id(120),
    candidateDiscovery: "tailwind-scanner",
    sourceSelectionId: id(121),
    projectAssetGraphId: id(122),
    catalogAuthorityId: id(123),
    scannerAuthorityId: id(124),
    harvesterAuthorityId: id(125),
    canonicalPrinterId: id(126),
    tailwindAuthorityId: id(127),
    lightningAuthorityId: id(128),
    nativeBindingAuthorityId: id(129),
    resolverPolicyId: id(130),
    optimizerPolicyId: id(131),
    safetyPolicyId: id(132),
    limitsId: id(133),
    accumulatorAlgorithm: "style-candidate-accumulator/1",
  });
  const accumulator = styleCandidateAccumulatorV1({
    revision: 1,
    epochId: epoch.epochId,
    candidates: seed === 0 ? ["p-4"] : ["grid", "p-4"],
  });
  const styled = styledProjectProjectionV3({
    revision: 3,
    epochId: epoch.epochId,
    selectedCssGraphId: epoch.selectedCssGraphId,
    candidateDiscovery: epoch.candidateDiscovery,
    selectedAssets: [],
    accumulatorId: accumulator.accumulatorId,
  });
  const evidence = finalStyleEvidenceV2({
    revision: 2,
    occurrenceRoot: id(134),
    importChainRoot: id(135),
    catalogEvidenceRoot: id(136),
    preservedMappingRoot: id(137),
  });
  const compileInput = finalStyleCompileInputV2({
    revision: 2,
    styledProjectId: styled.styledProjectId,
    accumulatorId: accumulator.accumulatorId,
    catalogAuthorityId: epoch.catalogAuthorityId,
    toolchainAuthorityId: id(138),
    nativeBindingAuthorityId: epoch.nativeBindingAuthorityId,
    resolverPolicyId: epoch.resolverPolicyId,
    optimizerPolicyId: epoch.optimizerPolicyId,
    safetyPolicyId: epoch.safetyPolicyId,
  });
  const emittedAssets = finalStyleEmittedAssetManifestV1({
    revision: 1,
    assets: [],
  });
  const css = finalStyleCssV1({
    revision: 1,
    bytes: new TextEncoder().encode(".p-4{padding:1rem}"),
  });
  const artifact = finalStyleArtifactV1({
    revision: 1,
    cssContentId: css.cssContentId,
    emittedAssetManifestId: emittedAssets.manifestId,
    urlRewritePolicyId: id(139),
    css,
    emittedAssets,
  });
  const safety = finalStyleSafetyCertificateV1({
    revision: 1,
    compileInputId: compileInput.compileInputId,
    artifactId: artifact.artifactId,
    safetyPolicyId: compileInput.safetyPolicyId,
    inputTrustClasses: ["open-workspace"],
  });
  const state = acceptedStyleStateV1({
    revision: 1,
    normalizedProjectRevisionId,
    epochId: epoch.epochId,
    accumulatorId: accumulator.accumulatorId,
    styledProjectId: styled.styledProjectId,
    evidenceId: evidence.evidenceId,
    compileInputId: compileInput.compileInputId,
    artifactId: artifact.artifactId,
    emittedAssetManifestId: artifact.emittedAssetManifestId,
    safetyCertificateId: safety.certificateId,
  });
  const objects = [
    {
      id: state.acceptedStyleStateId,
      bytes: encodeAcceptedStyleStateV1(state),
    },
    { id: epoch.epochId, bytes: encodeStyleAccumulatorEpochV1(epoch) },
    {
      id: accumulator.accumulatorId,
      bytes: encodeStyleCandidateAccumulatorV1(accumulator),
    },
    {
      id: styled.styledProjectId,
      bytes: encodeStyledProjectProjectionV3(styled),
    },
    { id: evidence.evidenceId, bytes: encodeFinalStyleEvidenceV2(evidence) },
    {
      id: compileInput.compileInputId,
      bytes: encodeFinalStyleCompileInputV2(compileInput),
    },
    { id: artifact.artifactId, bytes: encodeFinalStyleArtifactV1(artifact) },
    {
      id: safety.certificateId,
      bytes: encodeFinalStyleSafetyCertificateV1(safety),
    },
  ];
  return {
    values: {
      state,
      epoch,
      accumulator,
      styled,
      evidence,
      compileInput,
      artifact,
      safety,
    },
    binding: {
      epochId: epoch.epochId,
      acceptedAccumulatorId,
      candidateAdditions: seed === 0 ? ["p-4"] : ["grid"],
      accumulatorReset: acceptedAccumulatorId === null ? ("opening" as const) : ("none" as const),
      prospectiveAccumulatorId: accumulator.accumulatorId,
      styledProjectId: styled.styledProjectId,
      evidenceId: evidence.evidenceId,
      compileInputId: compileInput.compileInputId,
      artifactId: artifact.artifactId,
      emittedAssetManifestId: artifact.emittedAssetManifestId,
      safetyCertificateId: safety.certificateId,
      acceptedStyleStateId: state.acceptedStyleStateId,
    },
    publication: {
      acceptedStyleStateId: state.acceptedStyleStateId,
      objects,
    },
  };
}

function authenticStyleHarness() {
  const selected: ColdStyleCorpusV1 = Object.freeze({
    selectedCssGraphId: b3(180),
    projectAssetGraphId: b3(181),
    candidateDiscovery: "nf",
    catalogActive: false,
    selectedAssets: Object.freeze([]),
    authority: Object.freeze({
      sourceSelectionId: b3(182),
      catalogAuthorityId: b3(183),
      scannerAuthorityId: b3(184),
      harvesterAuthorityId: b3(185),
      canonicalPrinterId: b3(186),
      tailwindAuthorityId: b3(187),
      lightningAuthorityId: b3(188),
      toolchainAuthorityId: b3(189),
      nativeBindingAuthorityId: b3(190),
      resolverPolicyId: b3(191),
      optimizerPolicyId: b3(192),
      safetyPolicyId: b3(193),
      limitsId: COLD_STYLE_LIMITS_ID,
      urlRewritePolicyId: b3(194),
    }),
    providerInput: Object.freeze({}),
  }) as unknown as ColdStyleCorpusV1;
  const evidence = finalStyleEvidenceV2({
    revision: 2,
    occurrenceRoot: b3(195),
    importChainRoot: b3(196),
    catalogEvidenceRoot: b3(197),
    preservedMappingRoot: b3(198),
  });
  const compile = async (request: ColdStyleCompileRequest) => {
    const css = finalStyleCssV1({
      revision: 1,
      bytes: new TextEncoder().encode(".p-4{padding:1rem}"),
    });
    const emittedAssets = finalStyleEmittedAssetManifestV1({
      revision: 1,
      assets: [],
    });
    const artifact = finalStyleArtifactV1({
      revision: 1,
      cssContentId: css.cssContentId,
      emittedAssetManifestId: emittedAssets.manifestId,
      urlRewritePolicyId: request.corpus.authority.urlRewritePolicyId,
      css,
      emittedAssets,
    });
    return {
      ok: true as const,
      artifact,
      safetyCertificate: finalStyleSafetyCertificateV1({
        revision: 1,
        compileInputId: request.compileInput.compileInputId,
        artifactId: artifact.artifactId,
        safetyPolicyId: request.compileInput.safetyPolicyId,
        inputTrustClasses: ["open-workspace"],
      }),
      work: {
        tailwindBuilds: 1,
        tailwindCandidatesSubmitted: request.submittedCandidates.length,
        tailwindCompilerRebuilds: 0,
        lightningPasses: 2,
        assetRewritePasses: 1,
        finalStyleInspections: 1,
      },
      frontier: Object.freeze({ kind: "cold-style-compiler-frontier" as const }),
    };
  };
  const provider = createColdStyleProvider({
    async discover() {
      return {
        ok: true as const,
        value: {
          projectCandidates: ["p-4"],
          catalogCandidates: [],
          evidence,
          retainedEvidence: Object.freeze({
            kind: "retained-style-evidence-v1" as const,
            evidenceStateId: b3(199),
            evidenceId: evidence.evidenceId,
            candidateDiscovery: "nf" as const,
          }),
        },
        work: {
          candidateSourceUnitsScanned: 1,
          styleEvidenceUnitsRecomputed: 1,
        },
      };
    },
    async discoverWarm() {
      throw new Error("zero-change warm style unexpectedly discovered candidates");
    },
    compile,
    async compileWarm() {
      throw new Error("zero-addition warm style unexpectedly compiled");
    },
    async loadAccepted() {
      throw new Error("accepted material is supplied directly");
    },
    async discardFrontier() {},
    async promoteFrontier() {},
    async discardAcceptedFrontier() {},
    async rekeyAcceptedFrontier() {},
  });
  return { provider, selected };
}

function authenticStyleMaterial(prepared: PreparedColdStyleV1) {
  const material = prepared.material;
  return {
    values: {
      state: material.acceptedStyleState,
      epoch: material.epoch,
      accumulator: material.accumulator,
      styled: material.projection,
      evidence: material.evidence,
      compileInput: material.compileInput,
      artifact: material.artifact,
      safety: material.safetyCertificate,
    },
    binding: prepared.binding,
    publication: projectStylePublicationV1(prepared).publication,
  };
}

async function prospective(
  store?: SqliteAcceptedHistoryStore,
  completeSource: CompleteCanonicalProjectSourceV1 = source,
  completeAssets: CompleteCanonicalProjectAssetsV1 = assets,
  normalizedInput?: Parameters<typeof setup>[3],
  historyOptions?: Parameters<typeof setup>[4],
) {
  const state = setup(store, completeSource, completeAssets, normalizedInput, historyOptions);
  const projected = await state.history.projectOccurrence(
    state.request,
    new AbortController().signal,
  );
  if (projected.kind !== "projected") throw new Error("expected projection");
  return {
    ...state,
    projected,
    requestValue: acceptedMaterial(state, state.request, projected),
  };
}

async function noChangeSuccessor(
  value: ReturnType<typeof setup>,
  accepted: Awaited<ReturnType<ReturnType<typeof setup>["history"]["commit"]>> & {
    kind: "accepted";
  },
  ordinal: number,
  style?: ReturnType<typeof styleMaterial> | ReturnType<typeof authenticStyleMaterial>,
  configuration = accepted.accepted.admissionConfiguration,
) {
  const correspondenceId = `pci1_b3:${hex(ordinal)}` as const;
  const request = prospectiveAcceptedOccurrenceRequestV2({
    revision: 2,
    kind: "successor",
    from: {
      head: accepted.accepted.head,
      acceptedRevisionId: accepted.accepted.acceptedRevisionId,
    },
    sourceDelta: {
      revision: 1,
      fromSourceManifestId: accepted.accepted.sourceManifestId,
      mutations: [],
    },
    assetDelta: {
      revision: 1,
      fromAssetManifestId: accepted.accepted.projectAssetManifestId,
      mutations: [],
    },
    normalizedProjectRevisionId: value.normalized.normalizedProjectRevisionId,
    headProjectId: value.normalized.normalizedProjectRevisionId,
  });
  const projected = await value.history.projectOccurrence(request, new AbortController().signal);
  if (projected.kind !== "projected") throw new Error("expected successor projection");
  return acceptedMaterial(value, request, projected, correspondenceId, style, [], configuration);
}

describe("final AcceptedProjectHistory", () => {
  it("retains same-source configuration successors and original checkpoints across repeated recovery", async () => {
    const value = setup();
    const signal = new AbortController().signal;
    const opening = await value.history.projectOccurrence(value.request, signal);
    if (opening.kind !== "projected") throw new Error("expected opening projection");
    expect(opening.occurrence.sourceManifestId).toMatch(/^sm1_b3:/u);
    expect(opening.occurrence.projectAssetManifestId).toMatch(/^pam1_b3:/u);
    const first = await value.history.commit(
      acceptedMaterial(value, value.request, opening),
      signal,
    );
    if (first.kind !== "accepted") throw new Error("expected opening acceptance");
    expect(value.history.openingContentKept()).toBe(true);
    const checkpoint = await value.history.checkpoint();
    if (checkpoint.kind !== "checkpoint") throw new Error("expected checkpoint");
    const requested = Object.freeze({
      ...first.accepted.admissionConfiguration,
      defaultExecutor: { client: "interpreter", server: "interpreter" } as const,
      ssr: true,
    });
    const successor = await noChangeSuccessor(value, first, 254, undefined, requested);
    expect(successor.occurrenceRequest.kind).toBe("successor");
    if (successor.occurrenceRequest.kind !== "successor") throw new Error("expected successor");
    expect(successor.occurrenceRequest.sourceDelta.mutations).toEqual([]);
    expect(successor.occurrenceRequest.assetDelta.mutations).toEqual([]);
    const second = await value.history.commit(successor, signal);
    if (second.kind !== "accepted") throw new Error("expected configuration acceptance");
    expect(second.accepted.head.seq).toBe(first.accepted.head.seq + 1);
    expect(second.accepted.sourceManifestId).toBe(first.accepted.sourceManifestId);
    expect(second.accepted.projectAssetManifestId).toBe(first.accepted.projectAssetManifestId);
    expect(second.accepted.admissionConfiguration).toEqual(requested);
    // A same-source successor (a configuration change, a library swap, an upgrade) keeps the opening's content.
    expect(value.history.openingContentKept()).toBe(true);
    const historical = await value.history.loadAcceptedRevision(first.accepted);
    expect(historical.kind === "loaded" && historical.value.admissionConfiguration).toEqual(
      first.accepted.admissionConfiguration,
    );
    expect(checkpoint.checkpoint.accepted?.acceptedRecordId).toBe(first.accepted.acceptedRecordId);
    await value.history.close();
    const restartedStore = reopenStore(value.store);
    const restarted = createAcceptedProjectHistory({ store: restartedStore });
    expect((await restarted.recover()).kind).toBe("recovered");
    expect(restarted.accepted()).toEqual(second.accepted);
    expect(restarted.openingContentKept()).toBe(true);
    for (const accepted of [first.accepted, second.accepted])
      expect((await restarted.loadAcceptedRevision(accepted)).kind).toBe("loaded");
    await restarted.close();
    const againStore = reopenStore(restartedStore);
    const again = createAcceptedProjectHistory({ store: againStore });
    expect((await again.recover()).kind).toBe("recovered");
    expect(again.accepted()).toEqual(second.accepted);
    expect(again.accepted()?.head.seq).toBe(1);
    await again.close();
  });

  it("records each commit's origin and titles a karst successor 'Karst updated'", async () => {
    const value = setup();
    const signal = new AbortController().signal;
    const opening = await value.history.projectOccurrence(value.request, signal);
    if (opening.kind !== "projected") throw new Error("expected opening projection");
    const before = Date.now();
    // History records an opening's origin itself, whatever the caller named.
    const first = await value.history.commit(
      { ...acceptedMaterial(value, value.request, opening), origin: "agent" },
      signal,
    );
    if (first.kind !== "accepted") throw new Error("expected opening acceptance");
    expect(first.annotationAtAcceptance).toMatchObject({
      sequence: 0,
      title: "Initialize project",
      origin: "opening",
    });
    expect(first.annotationAtAcceptance.acceptedAt).toBeGreaterThanOrEqual(before);
    const configured = (accepted: typeof first, ssr: boolean) =>
      Object.freeze({ ...accepted.accepted.admissionConfiguration, ssr });
    // A successor that names no path, committed as Karst's: its generated title says so.
    const karst = await value.history.commit(
      {
        ...(await noChangeSuccessor(value, first, 254, undefined, configured(first, true))),
        origin: "karst",
      },
      signal,
    );
    if (karst.kind !== "accepted") throw new Error("expected karst acceptance");
    expect(karst.annotationAtAcceptance).toMatchObject({
      sequence: 1,
      title: "Karst updated",
      titleSource: "generated",
      origin: "karst",
    });
    // The same empty delta from any other origin keeps the generic title.
    const folder = await value.history.commit(
      {
        ...(await noChangeSuccessor(value, karst, 255, undefined, configured(karst, false))),
        origin: "folder",
      },
      signal,
    );
    if (folder.kind !== "accepted") throw new Error("expected folder acceptance");
    expect(folder.annotationAtAcceptance).toMatchObject({
      title: "Update project revision",
      origin: "folder",
    });
    // Reads report what each acceptance recorded.
    const page = await value.history.readHistoryPage({ limit: 10 });
    expect(page.entries.map(({ annotation }) => annotation)).toEqual([
      folder.annotationAtAcceptance,
      karst.annotationAtAcceptance,
      first.annotationAtAcceptance,
    ]);
    // A successor is never the opening: the store refuses it inside the accepting transaction.
    const claimed = await value.history.commit(
      {
        ...(await noChangeSuccessor(value, folder, 256, undefined, configured(folder, true))),
        origin: "opening",
      },
      signal,
    );
    expect(claimed).toMatchObject({
      kind: "held",
      diagnostics: [{ code: "KST_HISTORY_INTEGRITY_FAILED" }],
    });
    expect(value.history.accepted()?.head.seq).toBe(2);
    expect((await value.history.readHistoryPage({ limit: 10 })).entries).toHaveLength(3);
    await value.history.close();
  });

  it("titles a karst successor that changes only dependency files 'Karst updated', refuses one naming another path, and titles a karst restore 'Reset for a replay' whatever it changes", async () => {
    const encoder = new TextEncoder();
    const noAssets = { revision: 1 as const, assets: [] };
    const moduleA = (text: string) =>
      Object.freeze({ path: "src/a.ts", kind: "module" as const, bytes: encoder.encode(text) });
    const manifest = (version: string) =>
      Object.freeze({
        path: "package.json",
        kind: "dependency" as const,
        bytes: encoder.encode(`{"dependencies":{"karst":"${version}"}}`),
      });
    const openingSource = {
      revision: 1 as const,
      files: [moduleA("export const a = 1;")],
      dependencies: [manifest("1.0.0")],
    };
    /**
     * A `karst` successor that bumps `package.json`, and edits `src/a.ts` too when `edit`; with
     * `restore`, a restore of the opening (a replay load's reset).
     */
    const karstSuccessor = async (edit: boolean, restore = false) => {
      const value = await prospective(undefined, openingSource, noAssets);
      const signal = new AbortController().signal;
      const opening = await value.history.commit(value.requestValue, signal);
      if (opening.kind !== "accepted") throw new Error("expected opening");
      const leaves = (await buildCanonicalProjectSource(openingSource)).nodes;
      const before = (path: string) => {
        const leaf = leaves.find((node) => node.nodeKind === "leaf" && node.path === path);
        if (leaf === undefined || leaf.nodeKind !== "leaf") throw new Error("expected leaf");
        return { kind: leaf.kind, contentId: leaf.contentId, byteLength: leaf.byteLength };
      };
      const next = manifest("1.1.0");
      const edited = moduleA("export const a = 2;");
      const supplied = normalizedFixture(
        {
          revision: 1,
          files: [edit ? edited : openingSource.files[0]!],
          dependencies: [next],
        },
        noAssets,
      );
      const nextState = {
        ...value,
        normalized: supplied.normalized,
        manifest: supplied.manifest,
        normalizedNodes: supplied.normalizedNodes,
        normalizedMaterial: supplied.normalizedMaterial,
        authoredSiteProject: supplied.authoredSiteProject,
      };
      const request = prospectiveAcceptedOccurrenceRequestV2({
        revision: 2,
        kind: "successor",
        from: {
          head: opening.accepted.head,
          acceptedRevisionId: opening.accepted.acceptedRevisionId,
        },
        sourceDelta: {
          revision: 1,
          fromSourceManifestId: opening.accepted.sourceManifestId,
          mutations: [
            {
              path: "package.json",
              before: before("package.json"),
              after: { kind: "dependency", bytes: next.bytes },
            },
            ...(edit
              ? [
                  {
                    path: "src/a.ts",
                    before: before("src/a.ts"),
                    after: { kind: "module" as const, bytes: edited.bytes },
                  },
                ]
              : []),
          ],
        },
        assetDelta: {
          revision: 1,
          fromAssetManifestId: opening.accepted.projectAssetManifestId,
          mutations: [],
        },
        normalizedProjectRevisionId: supplied.normalized.normalizedProjectRevisionId,
        headProjectId: supplied.normalized.normalizedProjectRevisionId,
      });
      const projected = await value.history.projectOccurrence(request, signal);
      if (projected.kind !== "projected") throw new Error("expected successor projection");
      const target = {
        acceptedRevisionId: opening.accepted.acceptedRevisionId,
        acceptedRecordId: opening.accepted.acceptedRecordId,
      };
      const committed = await value.history.commit(
        {
          ...acceptedMaterial(nextState, request, projected, `pci1_b3:${hex(213)}`),
          origin: "karst",
          ...(restore
            ? {
                restoreProvenance: {
                  kind: "revision" as const,
                  target,
                  targetTitle: "Initialize project",
                },
              }
            : {}),
        },
        signal,
      );
      const head = value.history.accepted()?.head.seq;
      await value.history.close();
      return { committed, head, target };
    };
    // The dependency files Karst wrote beside a new derivation context are Karst's update.
    const dependencyOnly = await karstSuccessor(false);
    expect(dependencyOnly.committed).toMatchObject({
      kind: "accepted",
      annotationAtAcceptance: { title: "Karst updated", origin: "karst" },
    });
    // A karst successor naming any other path is malformed and installs nothing.
    const mixed = await karstSuccessor(true);
    expect(mixed.committed.kind).toBe("refused");
    expect(mixed.head).toBe(0);
    // A karst restore restores a revision's source, so it may change any path.
    const reset = await karstSuccessor(true, true);
    expect(reset.committed).toMatchObject({
      kind: "accepted",
      annotationAtAcceptance: {
        sequence: 1,
        title: "Reset for a replay",
        titleSource: "generated",
        origin: "karst",
        restoreProvenance: { kind: "revision", target: reset.target },
      },
    });
    expect(reset.head).toBe(1);
  });

  it("bounds projections that never commit: one past the bound recomputes, and its commit still lands", async () => {
    const encoder = new TextEncoder();
    const opened = {
      revision: 1 as const,
      files: [
        { path: "src/a.ts", kind: "module" as const, bytes: encoder.encode("export const a = 1") },
      ],
    };
    const value = setup(undefined, opened);
    const signal = new AbortController().signal;
    const opening = await value.history.projectOccurrence(value.request, signal);
    if (opening.kind !== "projected") throw new Error("expected opening projection");
    const accepted = await value.history.commit(
      acceptedMaterial(value, value.request, opening),
      signal,
    );
    if (accepted.kind !== "accepted") throw new Error("expected opening acceptance");
    const tree = await buildCanonicalProjectSource(opened);
    const leaf = tree.nodes.find((node) => node.nodeKind === "leaf" && node.path === "src/a.ts");
    if (leaf === undefined || leaf.nodeKind !== "leaf") throw new Error("expected source leaf");
    const attempt = (ordinal: number) =>
      prospectiveAcceptedOccurrenceRequestV2({
        revision: 2,
        kind: "successor",
        from: {
          head: accepted.accepted.head,
          acceptedRevisionId: accepted.accepted.acceptedRevisionId,
        },
        sourceDelta: {
          revision: 1,
          fromSourceManifestId: accepted.accepted.sourceManifestId,
          mutations: [
            {
              path: "src/a.ts",
              before: { kind: leaf.kind, contentId: leaf.contentId, byteLength: leaf.byteLength },
              after: { kind: "module", bytes: encoder.encode(`export const a = ${ordinal + 2}`) },
            },
          ],
        },
        assetDelta: {
          revision: 1,
          fromAssetManifestId: accepted.accepted.projectAssetManifestId,
          mutations: [],
        },
        normalizedProjectRevisionId: value.normalized.normalizedProjectRevisionId,
        headProjectId: value.normalized.normalizedProjectRevisionId,
      });
    const project = async (request: ReturnType<typeof attempt>) => {
      const projected = await value.history.projectOccurrence(request, signal);
      if (projected.kind !== "projected") throw new Error("expected projection");
      return projected;
    };
    const first = attempt(0);
    expect((await project(first)).work.sourceManifestNodesRead).toBeGreaterThan(0);
    // Retained: the same request answers from its entry, reading nothing.
    expect((await project(first)).work.sourceManifestNodesRead).toBe(0);
    const pending = await noChangeSuccessor(value, accepted, 241);
    for (let ordinal = 1; ordinal <= 64; ordinal += 1) await project(attempt(ordinal));
    // Evicted: the request recomputes, to the same occurrence.
    const again = await project(first);
    expect(again.work.sourceManifestNodesRead).toBeGreaterThan(0);
    expect(again.occurrence).toEqual((await project(first)).occurrence);
    // The commit of a request evicted before it arrives recomputes its material and lands.
    const committed = await value.history.commit(pending, signal);
    expect(committed.kind).toBe("accepted");
  });

  it("commits, loads and recovers with each committed-id registry bounded to one id", async () => {
    const value = setup(undefined, undefined, undefined, undefined, { committedIdLimit: 1 });
    const signal = new AbortController().signal;
    const opening = await value.history.projectOccurrence(value.request, signal);
    if (opening.kind !== "projected") throw new Error("expected opening projection");
    const first = await value.history.commit(
      acceptedMaterial(value, value.request, opening),
      signal,
    );
    if (first.kind !== "accepted") throw new Error("expected opening acceptance");
    // Every unchanged object the successor names was dropped from the registries and is read back.
    const second = await value.history.commit(await noChangeSuccessor(value, first, 240), signal);
    if (second.kind !== "accepted") throw new Error("expected successor acceptance");
    expect((await value.history.loadAcceptedRevision(first.accepted)).kind).toBe("loaded");
    await value.history.close();
    // After a restart, every unchanged object beyond the bound is read from its durable copy.
    const restartedStore = reopenStore(value.store);
    const restarted = createAcceptedProjectHistory({ store: restartedStore, committedIdLimit: 1 });
    expect((await restarted.recover()).kind).toBe("recovered");
    const third = await restarted.commit(
      await noChangeSuccessor({ ...value, store: restartedStore, history: restarted }, second, 241),
      signal,
    );
    if (third.kind !== "accepted") throw new Error("expected acceptance after restart");
    expect(third.accepted.head.seq).toBe(2);
    await restarted.close();
    const unboundedStore = reopenStore(restartedStore);
    const unbounded = createAcceptedProjectHistory({ store: unboundedStore });
    expect((await unbounded.recover()).kind).toBe("recovered");
    expect(unbounded.accepted()).toEqual(third.accepted);
    for (const accepted of [first.accepted, second.accepted, third.accepted]) {
      expect((await unbounded.loadAcceptedRevision(accepted)).kind).toBe("loaded");
    }
    await unbounded.close();
  });

  it("requires the preparer's opaque authored-site attempt for the exact prepared occurrence", async () => {
    const value = await prospective();
    const signal = new AbortController().signal;
    expect(() =>
      value.history.commit(
        {
          ...value.requestValue,
          authoredSiteAttempt: { ...value.requestValue.authoredSiteAttempt },
        },
        signal,
      ),
    ).toThrowError(/not owned by the exact prepared occurrence/);
    expect(() =>
      value.history.commit(
        {
          ...value.requestValue,
          prepared: { ...value.requestValue.prepared },
        },
        signal,
      ),
    ).toThrowError(/not owned by the exact prepared occurrence/);
    expect(() =>
      value.history.commit(
        {
          ...value.requestValue,
          occurrence: { ...value.requestValue.occurrence },
        },
        signal,
      ),
    ).toThrowError(/not owned by the exact prepared occurrence/);
    expect(value.history.accepted()).toBeNull();
  });

  it("makes acceptance current only after its COMMIT", async () => {
    // Trace: while the COMMIT runs, the head and the events are unchanged; the head, its material
    // and the `acceptance` event follow it.
    const store = sqliteStore();
    const events: string[] = [];
    const value = await prospective(store, source, assets, undefined, {
      observeProgress: (event) => events.push(event.kind),
    });
    const during: unknown[] = [];
    interceptCommits(store, (input, commit) => {
      during.push(value.history.accepted(), [...events]);
      return commit(input);
    });
    const committed = await value.history.commit(value.requestValue, new AbortController().signal);
    if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
    expect(during).toEqual([null, []]);
    expect(value.history.accepted()).toEqual(committed.accepted);
    expect(events).toEqual(["acceptance"]);
    expect(store.readCurrentSnapshot()?.entry.acceptedRevision).toEqual(committed.accepted);
    await expect(value.history.loadAcceptedRevision(committed.accepted)).resolves.toMatchObject({
      kind: "loaded",
      value: committed.accepted,
    });
  });

  it("holds a failed COMMIT with nothing installed, and a successor producing its objects inserts them", async () => {
    // Trace: H1 commits; H2's COMMIT fails, so H2 is held and H1 stays the head with its events and
    // committed ids. A successor equal to H2 produces H2's objects again; with registries bounded
    // to two ids, the retry still sends and writes every one of them.
    const store = sqliteStore();
    const events: string[] = [];
    const value = await prospective(store, source, assets, undefined, {
      committedIdLimit: 2,
      observeProgress: (event) => events.push(event.kind),
    });
    const commits: SqliteAcceptedHistoryCommitInput[] = [];
    let fail = false;
    interceptCommits(store, (input, commit) => {
      commits.push(input);
      if (fail) {
        fail = false;
        throw new Error("simulated fsync failure");
      }
      return commit(input);
    });
    const signal = new AbortController().signal;
    const h1 = await value.history.commit(value.requestValue, signal);
    if (h1.kind !== "accepted") throw new Error("expected H1");
    fail = true;
    const h2Candidate = await noChangeSuccessor(value, h1, 250);
    expect(await value.history.commit(h2Candidate, signal)).toMatchObject({
      kind: "held",
      diagnostics: [{ code: "KST_HISTORY_INTEGRITY_FAILED" }],
    });
    expect(value.history.accepted()).toEqual(h1.accepted);
    expect(events).toEqual(["acceptance"]);
    expect(store.readCurrentSnapshot()?.entry.acceptedRevision).toEqual(h1.accepted);

    const retry = await value.history.commit(await noChangeSuccessor(value, h1, 250), signal);
    if (retry.kind !== "accepted") throw new Error("expected the retried H2");
    expect(commits).toHaveLength(3);
    const key = (object: SqliteAcceptedHistoryCommitInput["objects"][number]) =>
      `${object.namespace}\0${object.objectId}\0${object.codec}`;
    const retried = new Set(commits[2]!.objects.map(key));
    const reproduced = commits[1]!.objects.filter((object) => retried.has(key(object)));
    expect(reproduced.length).toBeGreaterThan(0);
    expect(reproduced).toHaveLength(commits[1]!.objects.length);
    await value.history.close();

    const reopenedStore = reopenStore(store);
    for (const object of reproduced) {
      expect(
        reopenedStore.readObject({ namespace: object.namespace, objectId: object.objectId }),
      ).not.toBeNull();
    }
    const reopened = createAcceptedProjectHistory({ store: reopenedStore });
    expect((await reopened.recover()).kind).toBe("recovered");
    expect(reopened.accepted()).toEqual(retry.accepted);
    await expect(reopened.loadAcceptedRevision(retry.accepted)).resolves.toMatchObject({
      kind: "loaded",
    });
    await reopened.close();
  });

  it("hands the built revision to an overlap before its write, which waits for the overlap", async () => {
    // Trace: phase 1 builds H1 and hands it over with nothing stored; the write starts only once
    // the overlap's promise settles, and `durable` settles true after the head is installed.
    const store = sqliteStore();
    const value = await prospective(store);
    const order: string[] = [];
    interceptCommits(store, (input, commit) => {
      order.push("COMMIT");
      return commit(input);
    });
    let start!: () => void;
    let handed: ProspectiveAcceptedRevisionV1 | undefined;
    const committing = value.history.commit(value.requestValue, new AbortController().signal, {
      prospective: (built) => {
        handed = built;
        order.push("prospective");
        return new Promise<void>((resolve) => {
          start = resolve;
        });
      },
    });
    await vi.waitFor(() => expect(handed).toBeDefined());
    // The built revision is history's prospective head, and nothing is stored or current.
    expect(value.history.prospectiveAccepted()).toEqual(handed!.accepted);
    expect(value.history.accepted()).toBeNull();
    expect(store.readCurrentSnapshot()).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(order).toEqual(["prospective"]);
    const durable = handed!.durable.then((landed) => {
      order.push(`durable:${landed}`);
      // The head is installed before `durable` settles.
      expect(value.history.accepted()).toEqual(handed!.accepted);
      return landed;
    });
    start();
    const committed = await committing;
    if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
    expect(await durable).toBe(true);
    expect(order).toEqual(["prospective", "COMMIT", "durable:true"]);
    expect(committed.accepted).toEqual(handed!.accepted);
    expect(value.history.prospectiveAccepted()).toBeNull();
    expect(store.readCurrentSnapshot()?.entry.acceptedRevision).toEqual(committed.accepted);
  });

  it("settles an overlap's durable false when the write fails, with nothing installed", async () => {
    // Trace: H1 commits; H2 is built and handed over, then its COMMIT fails: the overlap reads
    // `durable` false, H2 is held, and H1 stays the stored and current head.
    const store = sqliteStore();
    const value = await prospective(store);
    const signal = new AbortController().signal;
    const h1 = await value.history.commit(value.requestValue, signal);
    if (h1.kind !== "accepted") throw new Error("expected H1");
    interceptCommits(store, () => {
      throw new Error("simulated fsync failure");
    });
    let durable: Promise<boolean> | undefined;
    const h2 = await value.history.commit(await noChangeSuccessor(value, h1, 250), signal, {
      prospective: async (built) => {
        durable = built.durable;
        expect(built.accepted.head.seq).toBe(h1.accepted.head.seq + 1);
      },
    });
    expect(h2).toMatchObject({
      kind: "held",
      diagnostics: [{ code: "KST_HISTORY_INTEGRITY_FAILED" }],
    });
    expect(await durable).toBe(false);
    expect(value.history.accepted()).toEqual(h1.accepted);
    expect(value.history.prospectiveAccepted()).toBeNull();
    expect(store.readCurrentSnapshot()?.entry.acceptedRevision).toEqual(h1.accepted);
  });

  it.each([
    ["after-commit", "accepted"],
    ["at-commit", "held"],
  ] as const)("settles an indeterminate COMMIT (%s) by its re-read: %s", async (point, outcome) => {
    let cut = true;
    const parent = mkdtempSync(join(tmpdir(), "karst-history-contract-"));
    historyRoots.push(parent);
    const store = SqliteAcceptedHistoryStore.createForTest(
      join(parent, "history"),
      { sessionId: "history-v2", walEpoch: "epoch", mode: "offline" },
      (fault) => {
        if (cut && fault === point) {
          cut = false;
          throw new Error("commit outcome lost");
        }
      },
    );
    historyStores.add(store);
    const value = await prospective(store);
    // Through an overlap: `durable` is true only for a COMMIT its re-read found, so a host
    // abandons a revision whose write outcome stays unknown.
    let durable: Promise<boolean> | undefined;
    const committed = await value.history.commit(value.requestValue, new AbortController().signal, {
      prospective: async (built) => {
        durable = built.durable;
      },
    });
    expect(await durable).toBe(outcome === "accepted");
    expect(value.history.prospectiveAccepted()).toBeNull();
    if (outcome === "accepted") {
      if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
      expect(value.history.accepted()).toEqual(committed.accepted);
      expect(store.readCurrentSnapshot()?.entry.acceptedRevision).toEqual(committed.accepted);
    } else {
      expect(committed).toMatchObject({
        kind: "held",
        diagnostics: [{ code: "KST_HISTORY_WRITE_OUTCOME_UNKNOWN" }],
      });
      expect(value.history.accepted()).toBeNull();
      expect(store.readCurrentSnapshot()).toBeNull();
    }
  });

  it("records a save's invocation key beside its annotation, outside accepted identity", async () => {
    // Trace: H1 opens without a key, H2 commits under key A. The lookup names H2 and H1 as its
    // predecessor; another id is absent. H3 under A again fails inside its transaction and installs
    // nothing; H3 under key B commits. The key survives an annotation edit, a reopen and the
    // evidence export and import; the same candidates without keys have the same identities.
    const key = (n: number) => ({
      invocationId: `ati1_b3:${hex(n)}`,
      attachment: `b3:${hex(100 + n)}`,
      fingerprint: `b3:${hex(200 + n)}`,
      ...(n === 2 ? { binding: `b3:${hex(300 + n)}` } : {}),
    });
    const signal = new AbortController().signal;
    const value = await prospective();
    expect(value.history.lookupInvocation(key(1).invocationId)).toEqual({ kind: "absent" });
    const h1 = await value.history.commit(value.requestValue, signal);
    if (h1.kind !== "accepted") throw new Error("expected H1");
    const h2 = await value.history.commit(
      { ...(await noChangeSuccessor(value, h1, 260)), invocation: key(1) },
      signal,
    );
    if (h2.kind !== "accepted") throw new Error(JSON.stringify(h2));
    const selector = (accepted: typeof h1.accepted) => ({
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
    });
    const found = {
      kind: "committed",
      accepted: h2.accepted,
      previous: selector(h1.accepted),
      key: key(1),
    };
    expect(value.history.lookupInvocation(key(1).invocationId)).toEqual(found);
    expect(value.history.lookupInvocation(key(2).invocationId)).toEqual({ kind: "absent" });

    const duplicate = await value.history.commit(
      { ...(await noChangeSuccessor(value, h2, 261)), invocation: key(1) },
      signal,
    );
    expect(duplicate).toMatchObject({
      kind: "held",
      diagnostics: [{ code: "KST_HISTORY_INTEGRITY_FAILED" }],
    });
    expect(value.history.accepted()).toEqual(h2.accepted);
    const h3 = await value.history.commit(
      { ...(await noChangeSuccessor(value, h2, 261)), invocation: key(2) },
      signal,
    );
    if (h3.kind !== "accepted") throw new Error(JSON.stringify(h3));
    expect(value.history.lookupInvocation(key(2).invocationId)).toMatchObject({
      kind: "committed",
      accepted: h3.accepted,
      previous: selector(h2.accepted),
      key: key(2),
    });

    await value.history.mutateHistory("invocation-annotate", {
      kind: "annotate-revision",
      selector: selector(h2.accepted),
      expectedVersion: 0,
      metadata: { title: "Edited save" },
    });
    expect(value.history.lookupInvocation(key(1).invocationId)).toEqual(found);
    await value.history.close();
    const reopened = createAcceptedProjectHistory({ store: reopenStore(value.store) });
    expect((await reopened.recover()).kind).toBe("recovered");
    expect(reopened.lookupInvocation(key(1).invocationId)).toEqual(found);
    await reopened.close();

    const reader = await openAcceptedProjectHistoryReadOnlyInternal(historyRoot(value.store));
    const userHistory = await reader.loadUserHistoryEvidence({
      head: h3.accepted.head,
      ...selector(h3.accepted),
    });
    expect(userHistory.annotations.rows.map((row) => row.invocation)).toEqual([
      null,
      key(1),
      key(2),
    ]);
    const imported = await verifyAcceptedUserHistoryEvidence(userHistory);
    expect(imported.annotations).toEqual(userHistory.annotations);
    expect(imported.annotations?.rows[1]?.current.title).toBe("Edited save");
    await reader.close();

    const plain = await prospective();
    const p1 = await plain.history.commit(plain.requestValue, signal);
    if (p1.kind !== "accepted") throw new Error("expected the keyless H1");
    const p2 = await plain.history.commit(await noChangeSuccessor(plain, p1, 260), signal);
    if (p2.kind !== "accepted") throw new Error("expected the keyless H2");
    expect(selector(p2.accepted)).toEqual(selector(h2.accepted));
    expect(plain.history.lookupInvocation(key(1).invocationId)).toEqual({ kind: "absent" });
  });

  it.each([
    ["settled by its re-read", false],
    ["whose re-read fails", true],
  ] as const)(
    "answers the invocation lookup after an indeterminate COMMIT %s",
    async (_, unresolved) => {
      // Trace: the COMMIT's outcome is lost before it lands. A re-read that settles it leaves the key
      // absent, and a retry under the same key commits once; one that fails holds the lookup.
      let cut = true;
      const parent = mkdtempSync(join(tmpdir(), "karst-history-contract-"));
      historyRoots.push(parent);
      const store = SqliteAcceptedHistoryStore.createForTest(
        join(parent, "history"),
        { sessionId: "history-v2", walEpoch: "epoch", mode: "offline" },
        (fault) => {
          if (cut && fault === "at-commit") {
            cut = false;
            throw new Error("commit outcome lost");
          }
        },
      );
      historyStores.add(store);
      if (unresolved)
        store.resolveIndeterminateAcceptance = () => {
          throw new Error("re-read failed");
        };
      const value = await prospective(store);
      const invocation = {
        invocationId: `ati1_b3:${hex(1)}`,
        attachment: `b3:${hex(2)}`,
        fingerprint: `b3:${hex(3)}`,
      };
      const signal = new AbortController().signal;
      expect(
        await value.history.commit({ ...value.requestValue, invocation }, signal),
      ).toMatchObject({
        kind: "held",
        diagnostics: [{ code: "KST_HISTORY_WRITE_OUTCOME_UNKNOWN" }],
      });
      if (unresolved) {
        expect(value.history.lookupInvocation(invocation.invocationId)).toMatchObject({
          kind: "held",
        });
        return;
      }
      expect(value.history.lookupInvocation(invocation.invocationId)).toEqual({ kind: "absent" });
      const retried = await value.history.commit({ ...value.requestValue, invocation }, signal);
      if (retried.kind !== "accepted") throw new Error(JSON.stringify(retried));
      expect(value.history.lookupInvocation(invocation.invocationId)).toMatchObject({
        kind: "committed",
        accepted: retried.accepted,
        previous: null,
      });
    },
  );

  it("commits the objects this process produced without verifying them again", async () => {
    const store = sqliteStore();
    let verified = 0;
    let objects = 0;
    const value = await prospective(store);
    interceptCommits(store, (input, commit) => {
      objects = input.objects.length;
      const global = globalThis as { __karstWorkSinkV1?: unknown };
      global.__karstWorkSinkV1 = {
        count: (name: string, amount = 1) => {
          if (name === "history.sqlite.commit-object-verify") verified += amount;
        },
        span: () => undefined,
        mark: () => undefined,
      };
      try {
        return commit(input);
      } finally {
        delete global.__karstWorkSinkV1;
      }
    });
    const committed = await value.history.commit(value.requestValue, new AbortController().signal);
    if (committed.kind !== "accepted") throw new Error("expected acceptance");
    expect(objects).toBeGreaterThan(0);
    expect(verified).toBe(0);
    // The committed objects still decode when read.
    const roster = committed.accepted.authoredSites.rosterId;
    expect(
      store.readVerifiedObject({
        namespace: "authored-site-roster",
        objectId: roster,
        codec: "authored-site-roster/1",
      })?.kind,
    ).toBe("durable-object");
    expect((await value.history.loadAuthoredSiteRoster(roster)).kind).toBe("loaded");
    const foreign = hashCanonicalId("b3:", new TextEncoder().encode("roster outside this history"));
    expect((await value.history.loadAuthoredSiteRoster(foreign)).kind).toBe("absent");
  });

  it("does not load a retained roster whose head entry binds another roster", async () => {
    const store = sqliteStore();
    let stray: ReturnType<typeof authoredSiteRoster> | undefined;
    const value = await prospective(store);
    interceptCommits(store, (input, commit) => {
      // A well-formed roster at the accepted head that the entry does not name.
      const text = "export const value = 1;\n";
      stray = authoredSiteRoster({
        revision: 1,
        head: {
          sessionId: input.entry.headSessionId,
          walEpoch: input.entry.headWalEpoch,
          seq: input.entry.headSequence,
          projectId: input.entry.headProjectId as never,
        },
        rows: [
          {
            kind: "declaration",
            ref: { container: { kind: "module", modulePath: "src/App.tsx" }, siteId: "s0" },
            sourceParent: null,
            occurrencePath: [{ parentKind: "Module", role: "statement", index: 0 }],
            contentId: hashCanonicalId("b3:", new TextEncoder().encode(text)) as `b3:${string}`,
            span: { start: 0, end: text.length - 1 },
            nfKind: "VarDecl",
            declarations: [{ scope: "module", modulePath: "src/App.tsx", localName: "value" }],
          },
        ],
      });
      return commit({
        ...input,
        objects: [
          ...input.objects,
          sqliteAcceptedHistoryDurableObject(
            encodeDurableProgramObject({ family: "authored-site-roster", value: stray }),
          ),
        ],
      });
    });
    const committed = await value.history.commit(value.requestValue, new AbortController().signal);
    if (committed.kind !== "accepted" || stray === undefined)
      throw new Error("expected acceptance");
    expect(stray.head).toEqual(committed.accepted.head);
    expect(stray.rosterId).not.toBe(committed.accepted.authoredSites.rosterId);
    expect(
      store.readVerifiedObject({
        namespace: "authored-site-roster",
        objectId: stray.rosterId,
        codec: "authored-site-roster/1",
      })?.kind,
    ).toBe("durable-object");
    expect((await value.history.loadAuthoredSiteRoster(stray.rosterId)).kind).toBe("absent");
    const own = await value.history.loadAuthoredSiteRoster(
      committed.accepted.authoredSites.rosterId,
    );
    expect(own.kind).toBe("loaded");
  });

  it("sends a canonical object only until a COMMIT owns its id", async () => {
    const store = sqliteStore();
    const commits: SqliteAcceptedHistoryCommitInput[] = [];
    const value = await prospective(store);
    interceptCommits(store, (input, commit) => {
      commits.push(input);
      return commit(input);
    });
    const signal = new AbortController().signal;
    const opening = await value.history.commit(value.requestValue, signal);
    if (opening.kind !== "accepted") throw new Error("expected opening acceptance");
    const second = await value.history.commit(await noChangeSuccessor(value, opening, 252), signal);
    if (second.kind !== "accepted") throw new Error("expected second acceptance");
    const third = await value.history.commit(await noChangeSuccessor(value, second, 253), signal);
    if (third.kind !== "accepted") throw new Error("expected third acceptance");
    expect(commits).toHaveLength(3);
    const key = (object: SqliteAcceptedHistoryCommitInput["objects"][number]) =>
      `${object.namespace}\0${object.objectId}\0${object.codec}`;
    const openingKeys = new Set(commits[0]!.objects.map(key));
    const secondKeys = new Set(commits[1]!.objects.map(key));
    expect(commits[1]!.objects.every((object) => !openingKeys.has(key(object)))).toBe(true);
    expect(
      commits[2]!.objects.every(
        (object) => !openingKeys.has(key(object)) && !secondKeys.has(key(object)),
      ),
    ).toBe(true);
  });

  it.each([
    [
      "a statement before COMMIT",
      () => (sql: string) => sql.includes("INSERT INTO accepted_entries"),
    ],
    ["the acceptance's COMMIT", acceptanceCommit],
  ] as const)(
    "holds an acceptance with KST_BROWSER_STORAGE_QUOTA_EXCEEDED when the browser quota refuses %s",
    async (_point, matcher) => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        const { store, failNext } = browserStore();
        const value = await prospective(store);
        failNext(matcher());
        const committed = await value.history.commit(
          value.requestValue,
          new AbortController().signal,
        );
        expect(committed).toMatchObject({ kind: "held", diagnostics: [ACCEPTED_HISTORY_QUOTA] });
        expect(value.history.accepted()).toBeNull();
        expect(store.readCurrentSnapshot()).toBeNull();
      } finally {
        consoleError.mockRestore();
      }
    },
  );

  it("counts repeated asset hashing and restores nested scopes after a failure", () => {
    let outer = 0,
      inner = 0;
    observeProjectAssetHashing(
      () => {
        outer += 1;
      },
      () => {
        projectAssetContentIdV1(Uint8Array.of(1));
        expect(() =>
          observeProjectAssetHashing(
            () => {
              inner += 1;
            },
            () => {
              projectAssetContentIdV1(Uint8Array.of(1));
              throw new Error("codec cut");
            },
          ),
        ).toThrow("codec cut");
        projectAssetContentIdV1(Uint8Array.of(1));
      },
    );
    projectAssetContentIdV1(Uint8Array.of(1));
    expect({ outer, inner }).toEqual({ outer: 2, inner: 1 });
  });
  it("validates complete asset carriers without deriving discarded content IDs", () => {
    let hashes = 0;
    const bytes = Uint8Array.of(
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a,
      0,
      0,
      0,
      13,
      0x49,
      0x48,
      0x44,
      0x52,
      1,
    );
    observeProjectAssetHashing(
      () => {
        hashes += 1;
      },
      () => {
        expect(
          canonicalCompleteProjectAssetsV1({
            revision: 1,
            assets: [{ path: "public/a.png", bytes }],
          }).assets[0]!.bytes,
        ).toEqual(bytes);
        expect(() =>
          canonicalCompleteProjectAssetsV1({
            revision: 1,
            assets: [{ path: "public/a.png", bytes: Uint8Array.of(1) }],
          }),
        ).toThrow();
      },
    );
    expect(hashes).toBe(0);
  });

  it("names each artifact object from its piece id, hashing no artifact envelope, and verifies it after a restart", async () => {
    const moduleSource = {
      revision: 1 as const,
      files: ["a", "b"].map((name) => ({
        path: `src/${name}.ts`,
        kind: "module" as const,
        bytes: new TextEncoder().encode(`export const ${name} = 1;`),
      })),
    };
    const value = await prospective(
      sqliteStore({ sessionId: "artifact-object-ids" }),
      moduleSource,
    );
    hashProbe.artifactEnvelopes = 0;
    const h1 = await value.history.commit(value.requestValue, new AbortController().signal);
    if (h1.kind !== "accepted") throw new Error("expected H1");
    const artifactReferences = () => {
      const database = new DatabaseSync(join(historyRoot(value.store), "history.sqlite"), {
        readOnly: true,
      });
      const rows = database
        .prepare(
          `SELECT bytes FROM canonical_objects
           WHERE namespace = 'accepted-history-object' AND codec = 'accepted-history-reference/2'`,
        )
        .all()
        .map((row) => JSON.parse(new TextDecoder().decode(row.bytes as Uint8Array)) as unknown[])
        .filter((row) => row[1] === "artifact");
      database.close();
      return rows.length;
    };
    // Each normalized module's bytes are an `artifact` object.
    const stored = artifactReferences();
    expect(stored).toBeGreaterThanOrEqual(2);
    expect(hashProbe.artifactEnvelopes).toBe(0);
    // An unchanged successor names the same artifact objects: nothing new is stored.
    const h2 = await value.history.commit(
      await noChangeSuccessor(value, h1, 167),
      new AbortController().signal,
    );
    if (h2.kind !== "accepted") throw new Error("expected H2");
    expect(artifactReferences()).toBe(stored);
    expect(hashProbe.artifactEnvelopes).toBe(0);
    await value.history.close();
    // A verifying load after a restart checks each object against the rule and its piece.
    const restarted = createAcceptedProjectHistory({
      store: reopenStore(value.store),
      verifyLoadedMaterial: true,
    });
    expect((await restarted.recover()).kind).toBe("recovered");
    for (const accepted of [h1.accepted, h2.accepted])
      expect(await restarted.loadAcceptedRevision(accepted)).toMatchObject({ kind: "loaded" });
    await restarted.close();
    // Export carries each artifact object and its piece; import checks both against the rule.
    const reader = await openAcceptedProjectHistoryReadOnlyInternal(historyRoot(value.store));
    const evidence = await reader.loadEvidence({ ...h2.accepted, head: h2.accepted.head });
    await reader.close();
    await expect(verifyAcceptedHistoryEvidence(evidence)).resolves.toMatchObject({
      accepted: { acceptedRecordId: h2.accepted.acceptedRecordId },
    });
    const artifact = evidence.objects.find((object) => object.kind === "artifact")!;
    const flip = (bytes: Uint8Array) => {
      const copy = Uint8Array.from(bytes);
      copy[0]! ^= 1;
      return copy;
    };
    await expect(
      verifyAcceptedHistoryEvidence({
        ...evidence,
        objects: evidence.objects.map((object) =>
          object === artifact ? { ...object, bytes: flip(object.bytes) } : object,
        ),
      }),
    ).rejects.toThrow("digest mismatch");
    const piece = evidence.durableObjects.find((object) => object.family === "artifact-piece")!;
    await expect(
      verifyAcceptedHistoryEvidence({
        ...evidence,
        durableObjects: evidence.durableObjects.map((object) =>
          object === piece ? { ...object, bytes: flip(object.bytes) } : object,
        ),
      }),
    ).rejects.toMatchObject({ code: "KST_HISTORY_INTEGRITY_FAILED", objectId: piece.id });
  }, 30_000);
  it("returns cancelled with an exact zero work report", async () => {
    const value = setup();
    const controller = new AbortController();
    controller.abort();
    const attempt = await value.history.projectOccurrence(value.request, controller.signal);
    expect(attempt).toMatchObject({
      kind: "cancelled",
      work: { nodesWritten: 0 },
    });
  });
  it("holds malformed canonical input with KST_AUTHORING_COORDINATION_FAILED", async () => {
    const value = setup();
    const attempt = await value.history.projectOccurrence(
      { ...value.request, requestId: `paor2_b3:${hex(99)}` },
      new AbortController().signal,
    );
    expect(attempt).toMatchObject({
      kind: "held",
      diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED" }],
    });
  });
  it("commits canonical bytes and resolves the accepted value through the SQLite owner", async () => {
    const value = await prospective();
    hashProbe.ids.length = 0;
    const attempt = await value.history.commit(value.requestValue, new AbortController().signal);
    if (attempt.kind !== "accepted") throw new Error("expected acceptance");
    const acceptedObjectIds = hashProbe.ids.filter((id) => id.startsWith("aho1_b3:"));
    expect(acceptedObjectIds.length).toBeGreaterThan(0);
    expect(acceptedObjectIds).toHaveLength(new Set(acceptedObjectIds).size);
    const snapshot = value.store.readCurrentSnapshot();
    const reachable: object[] = [snapshot!.entry];
    const seen = new Set<object>();
    let reachableByteArrays = 0;
    while (reachable.length > 0) {
      const current = reachable.pop()!;
      if (seen.has(current)) continue;
      seen.add(current);
      if (current instanceof Uint8Array) {
        reachableByteArrays += 1;
        continue;
      }
      expect(Object.isFrozen(current)).toBe(true);
      for (const child of Object.values(current)) {
        if (typeof child === "object" && child !== null) reachable.push(child);
      }
    }
    expect(reachableByteArrays).toBe(0);
    hashProbe.prefixes.length = 0;
    const encoded = encodeFinalAcceptedHistoryWalEntryV3(snapshot!.entry);
    expect(snapshot?.entryBytes).toEqual(encoded);
    expect(hashProbe.prefixes.filter((prefix) => prefix === "scw3_b3:")).toHaveLength(0);
    encoded.fill(0);
    expect(encodeFinalAcceptedHistoryWalEntryV3(snapshot!.entry)).toEqual(snapshot?.entryBytes);
    expect(() =>
      encodeFinalAcceptedHistoryWalEntryV3({
        ...snapshot!.entry,
        assessment: {
          ...snapshot!.entry.assessment,
          assessmentId: `aa2_b3:${hex(138)}`,
        },
      } as never),
    ).toThrow(/final WAL entry was not created or decoded/u);
    const read = (objectId: string) => value.store.readStoredHistoryObject(objectId)!;
    const corrupted = Uint8Array.from(snapshot!.entryBytes);
    corrupted[corrupted.byteLength - 1] ^= 1;
    expect(() => decodeFinalAcceptedHistoryWalEntryV3(corrupted, read)).toThrow();
    expect(decodeFinalAcceptedHistoryWalEntryV3(snapshot!.entryBytes, read).entryId).toBe(
      snapshot!.entry.entryId,
    );
    expect(
      await value.history.lookupAcceptedAssessment(value.requestValue.assessment),
    ).toMatchObject({
      kind: "accepted",
      value: { acceptedRecordId: attempt.accepted.acceptedRecordId },
    });
    expect(await value.history.loadAcceptedRevision(attempt.accepted)).toMatchObject({
      kind: "loaded",
      value: attempt.accepted,
    });
  });
  it("retains loaded accepted material without exposing bytes", async () => {
    const files = {
      revision: 1 as const,
      files: [
        {
          path: "src/a.ts",
          kind: "module" as const,
          bytes: new TextEncoder().encode("export const a = 1"),
        },
      ],
    };
    const images = {
      revision: 1 as const,
      assets: [
        {
          path: "public/a.png",
          bytes: Uint8Array.of(
            0x89,
            0x50,
            0x4e,
            0x47,
            0x0d,
            0x0a,
            0x1a,
            0x0a,
            0,
            0,
            0,
            13,
            0x49,
            0x48,
            0x44,
            0x52,
            1,
          ),
        },
      ],
    };
    const value = await prospective(undefined, files, images);
    const committed = await value.history.commit(value.requestValue, new AbortController().signal);
    if (committed.kind !== "accepted") throw new Error("expected acceptance");
    const selector = committed.accepted;
    const before = value.store.workSnapshot();
    const first = await value.history.loadAcceptedRevision(selector);
    if (first.kind !== "loaded") throw new Error("expected material");
    // The committed material is retained with its row value, so the load reads no row.
    expect(first.work.nodesRead).toBe(0);
    const afterFirst = value.store.workSnapshot();
    expect(afterFirst.entriesDecoded).toBe(before.entriesDecoded);
    const sidecarBytes = first.material.sidecars.map((sidecar) => sidecar.bytes);
    const styleBytes = first.material.stylePublication?.objects.map((object) => object.bytes);
    first.material.source.files[0]!.bytes.fill(0);
    first.material.assets.assets[0]!.bytes.fill(0);
    first.material.normalized.material[0]!.bytes.fill(0);
    for (const sidecar of first.material.sidecars) sidecar.bytes.fill(0);
    for (const object of first.material.stylePublication?.objects ?? []) object.bytes.fill(0);

    const second = await value.history.loadAcceptedRevision(selector);
    if (second.kind !== "loaded") throw new Error("expected retained material");
    expect(second.work.nodesRead).toBe(0);
    expect(second.material).toBe(first.material);
    expect(second.material.source).toEqual({ ...files, dependencies: [] });
    expect(second.material.assets).toEqual(images);
    expect(second.material.normalized.material[0]!.bytes).toEqual(
      value.normalizedMaterial[0]!.bytes,
    );
    expect(second.material.sidecars.map((sidecar) => sidecar.bytes)).toEqual(sidecarBytes);
    expect(second.material.stylePublication?.objects.map((object) => object.bytes)).toEqual(
      styleBytes,
    );
    expect(Object.isFrozen(second.material)).toBe(true);
    expect(value.store.workSnapshot().objectsRead).toBe(afterFirst.objectsRead);
    expect(value.store.workSnapshot().entriesDecoded).toBe(afterFirst.entriesDecoded);
  });
  it("refuses a second opening at commit even when projected before the first acceptance", async () => {
    const value = await prospective();
    const alternative = acceptedMaterial(
      value,
      value.request,
      value.projected,
      undefined,
      styleMaterial(value.normalized.normalizedProjectRevisionId),
    );
    const first = await value.history.commit(value.requestValue, new AbortController().signal);
    if (first.kind !== "accepted") throw new Error("expected opening");
    expect(await value.history.commit(alternative, new AbortController().signal)).toMatchObject({
      kind: "stale",
    });
    expect(value.history.accepted()).toEqual(first.accepted);
    expect(await value.history.recover()).toMatchObject({
      kind: "recovered",
      accepted: first.accepted,
    });
  });
  it("rejects an obsolete successor before publication after another successor wins", async () => {
    const value = await prospective();
    const first = await value.history.commit(value.requestValue, new AbortController().signal);
    if (first.kind !== "accepted") throw new Error("expected opening");
    const candidate = await noChangeSuccessor(value, first, 211);
    const second = await value.history.commit(candidate, new AbortController().signal);
    if (second.kind !== "accepted") throw new Error("expected successor");
    expect(await value.history.commit(candidate, new AbortController().signal)).toMatchObject({
      kind: "stale",
    });
  });
  it("cancels commit before publication without changing accepted state", async () => {
    const value = await prospective();
    const controller = new AbortController();
    controller.abort();
    expect(await value.history.commit(value.requestValue, controller.signal)).toMatchObject({
      kind: "cancelled",
      work: { nodesWritten: 0 },
    });
    expect(value.history.accepted()).toBeNull();
    expect(value.store.readCurrentSnapshot()).toBeNull();
  });
  it("refuses an input codec range failure with KST_AUTHORING_COORDINATION_FAILED", async () => {
    const value = await prospective();
    const request = {
      ...value.requestValue,
      get normalized(): typeof value.requestValue.normalized {
        throw new RangeError("canonical input exceeds its byte limit");
      },
    };
    expect(await value.history.commit(request, new AbortController().signal)).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED" }],
    });
    expect(value.history.accepted()).toBeNull();
  });
  it("uses constructor-built normalized tree nodes as they are and round-trips any other node once", async () => {
    const decodes = async (run: () => Promise<unknown>): Promise<number> => {
      let count = 0;
      const global = globalThis as { __karstWorkSinkV1?: unknown };
      global.__karstWorkSinkV1 = {
        count: (name: string, amount = 1) => {
          if (name === "history.commit.normalized-node-decodes") count += amount;
        },
        span: () => undefined,
        mark: () => undefined,
      };
      try {
        await run();
      } finally {
        delete global.__karstWorkSinkV1;
      }
      return count;
    };
    const files = {
      revision: 1 as const,
      files: ["src/a.ts", "src/b.ts", "src/c.ts"].map((path) => ({
        path,
        kind: "module" as const,
        bytes: new TextEncoder().encode(`export const ${path.slice(4, 5)} = 1;`),
      })),
    };
    const first = await prospective(undefined, files);
    const nodes = first.requestValue.normalized.nodes;
    expect(nodes.length).toBeGreaterThan(0);
    // The normalized-tree constructors built these nodes, so they are canonical as they are.
    expect(
      await decodes(async () => {
        expect(
          await first.history.commit(first.requestValue, new AbortController().signal),
        ).toMatchObject({ kind: "accepted" });
      }),
    ).toBe(0);
    // A structurally equal copy is another value: it is round-tripped once.
    const copies = nodes.map((node) => Object.freeze({ ...node }));
    const second = await prospective(undefined, files);
    const copied = {
      ...second.requestValue,
      normalized: registeredNormalizedPublication({
        ...second.requestValue.normalized,
        nodes: copies,
      }),
    };
    expect(
      await decodes(async () => {
        expect(await second.history.commit(copied, new AbortController().signal)).toMatchObject({
          kind: "accepted",
        });
      }),
    ).toBe(nodes.length);
  });
  it("checks a normalized branch against its children once per history", async () => {
    const checks = async (run: () => Promise<unknown>): Promise<number> => {
      let count = 0;
      const global = globalThis as { __karstWorkSinkV1?: unknown };
      global.__karstWorkSinkV1 = {
        count: (name: string, amount = 1) => {
          if (name === "history.commit.normalized-branch-checks") count += amount;
        },
        span: () => undefined,
        mark: () => undefined,
      };
      try {
        await run();
      } finally {
        delete global.__karstWorkSinkV1;
      }
      return count;
    };
    const files = {
      revision: 1 as const,
      files: ["src/a.ts", "src/b.ts", "src/c.ts"].map((path) => ({
        path,
        kind: "module" as const,
        bytes: new TextEncoder().encode(`export const ${path.slice(4, 5)} = 1;`),
      })),
    };
    const value = await prospective(undefined, files);
    const branches = value.requestValue.normalized.nodes.filter(
      (node) => node.kind === "branch",
    ).length;
    expect(branches).toBe(2);
    let opening: Awaited<ReturnType<typeof value.history.commit>> | undefined;
    expect(
      await checks(async () => {
        opening = await value.history.commit(value.requestValue, new AbortController().signal);
      }),
    ).toBe(branches);
    if (opening?.kind !== "accepted") throw new Error("expected opening");
    // The successor supplies the same tree; the history holds every branch of it.
    const successor = await noChangeSuccessor(value, opening, 183);
    expect(successor.normalized.nodes.filter((node) => node.kind === "branch")).toHaveLength(
      branches,
    );
    expect(
      await checks(async () => {
        expect(await value.history.commit(successor, new AbortController().signal)).toMatchObject({
          kind: "accepted",
        });
      }),
    ).toBe(0);
  });
  describe("normalized leaf checks at commit", () => {
    const encoder = new TextEncoder();
    const module = (path: string, text: string) => ({
      path,
      kind: "module" as const,
      bytes: encoder.encode(text),
    });
    const noAssets = { revision: 1 as const, assets: [] };
    const openingSource = {
      revision: 1 as const,
      files: [
        module("src/a.ts", "export const a = 1;"),
        module("src/b.ts", "export const b = 1;"),
        module("src/c.ts", "export const c = 1;"),
      ],
    };
    type Publication = ReturnType<typeof acceptedMaterial>["normalized"];
    /**
     * Commits an opening of three modules, then a successor whose delta edits `src/a.ts` (and
     * deletes `src/b.ts` when `deleteB`), supplying the normalized tree of `normalizedSource`,
     * as `publication` changes it.
     */
    async function successor(
      normalizedSource: CompleteCanonicalProjectSourceV1,
      deleteB = false,
      publication: (value: Publication) => Publication = (value) => value,
    ) {
      const value = await prospective(undefined, openingSource, noAssets);
      const signal = new AbortController().signal;
      const opening = await value.history.commit(value.requestValue, signal);
      if (opening.kind !== "accepted") throw new Error("expected opening");
      const leaves = (await buildCanonicalProjectSource(openingSource)).nodes;
      const before = (path: string) => {
        const leaf = leaves.find((node) => node.nodeKind === "leaf" && node.path === path);
        if (leaf === undefined || leaf.nodeKind !== "leaf") throw new Error("expected leaf");
        return { kind: leaf.kind, contentId: leaf.contentId, byteLength: leaf.byteLength };
      };
      const sourceFixture = normalizedFixture(
        {
          revision: 1,
          files: [
            module("src/a.ts", "export const a = 2;"),
            ...openingSource.files.slice(deleteB ? 2 : 1),
          ],
        },
        noAssets,
      );
      const supplied = normalizedFixture(normalizedSource, noAssets);
      const nextState = {
        ...value,
        normalized: supplied.normalized,
        manifest: supplied.manifest,
        normalizedNodes: supplied.normalizedNodes,
        normalizedMaterial: supplied.normalizedMaterial,
        authoredSiteProject: sourceFixture.authoredSiteProject,
      };
      const request = prospectiveAcceptedOccurrenceRequestV2({
        revision: 2,
        kind: "successor",
        from: {
          head: opening.accepted.head,
          acceptedRevisionId: opening.accepted.acceptedRevisionId,
        },
        sourceDelta: {
          revision: 1,
          fromSourceManifestId: opening.accepted.sourceManifestId,
          mutations: [
            {
              path: "src/a.ts",
              before: before("src/a.ts"),
              after: { kind: "module", bytes: encoder.encode("export const a = 2;") },
            },
            ...(deleteB ? [{ path: "src/b.ts", before: before("src/b.ts"), after: null }] : []),
          ],
        },
        assetDelta: {
          revision: 1,
          fromAssetManifestId: opening.accepted.projectAssetManifestId,
          mutations: [],
        },
        normalizedProjectRevisionId: supplied.normalized.normalizedProjectRevisionId,
        headProjectId: supplied.normalized.normalizedProjectRevisionId,
      });
      const projected = await value.history.projectOccurrence(request, signal);
      if (projected.kind !== "projected") throw new Error("expected successor projection");
      const candidate = acceptedMaterial(nextState, request, projected, `pci1_b3:${hex(212)}`);
      let checks = 0;
      const global = globalThis as { __karstWorkSinkV1?: unknown };
      global.__karstWorkSinkV1 = {
        count: (name: string, amount = 1) => {
          if (name === "history.commit.normalized-leaf-checks") checks += amount;
        },
        span: () => undefined,
        mark: () => undefined,
      };
      try {
        const committed = await value.history.commit(
          { ...candidate, normalized: publication(candidate.normalized) },
          signal,
        );
        return { committed, checks, history: value.history, store: value.store };
      } finally {
        delete global.__karstWorkSinkV1;
      }
    }

    it("checks only the changed leaves against source", async () => {
      const { committed, checks, history } = await successor({
        revision: 1,
        files: [module("src/a.ts", "export const a = 2;"), ...openingSource.files.slice(1)],
      });
      expect(committed).toMatchObject({ kind: "accepted" });
      expect(checks).toBe(1);
      await history.close();
    });

    it("loses the opening's content at a content successor, for good and across recovery", async () => {
      const edited = {
        revision: 1 as const,
        files: [module("src/a.ts", "export const a = 2;"), ...openingSource.files.slice(1)],
      };
      const { committed, history, store } = await successor(edited);
      expect(committed).toMatchObject({ kind: "accepted" });
      expect(history.openingContentKept()).toBe(false);
      await history.close();
      const restarted = createAcceptedProjectHistory({ store: reopenStore(store) });
      expect((await restarted.recover()).kind).toBe("recovered");
      expect(restarted.accepted()?.head.seq).toBe(1);
      expect(restarted.openingContentKept()).toBe(false);
      await restarted.close();
    });

    it.each([
      [
        "a supplied leaf the delta deleted",
        {
          revision: 1 as const,
          files: [module("src/a.ts", "export const a = 2;"), ...openingSource.files.slice(1)],
        },
        true,
      ],
      [
        "a leaf outside the predecessor at a path the source lacks",
        {
          revision: 1 as const,
          files: [
            module("src/a.ts", "export const a = 2;"),
            openingSource.files[1]!,
            module("src/d.ts", "export const c = 1;"),
          ],
        },
        false,
      ],
      // A path fixes its source kind (.ts/.tsx module, .css stylesheet, asset), so a leaf whose
      // kind differs at an unchanged path cannot be constructed.
    ] as const)("refuses %s", async (_name, supplied, deleteB) => {
      const { committed, history } = await successor(supplied, deleteB);
      expect(committed).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_AUTHORING_COORDINATION_FAILED",
            repair: { params: { component: "accepted-history-input", reason: "malformed-input" } },
          },
        ],
      });
      await history.close();
    });

    const edited = {
      revision: 1 as const,
      files: [module("src/a.ts", "export const a = 2;"), ...openingSource.files.slice(1)],
    };
    it.each<[string, (value: Publication) => Publication]>([
      [
        "a node the publication resolves under another id",
        (value) => {
          const tree = registeredNormalizedPublicationTreeV1(value)!;
          const leafAt = (path: string) =>
            value.nodes.find((node) => node.kind === "leaf" && node.value.path === path)!;
          const [changed, held] = [leafAt("src/a.ts"), leafAt("src/c.ts")];
          return registerNormalizedPublicationTreeV1(Object.freeze({ ...value }), {
            root: tree.root,
            resolve: (id) => (id === changed.id ? held : tree.resolve(id)),
            material: tree.material,
          });
        },
      ],
    ])("refuses %s", async (_name, publication) => {
      const { committed, history } = await successor(edited, false, publication);
      expect(committed).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_AUTHORING_COORDINATION_FAILED",
            repair: { params: { component: "accepted-history-input", reason: "malformed-input" } },
          },
        ],
      });
      await history.close();
    });
  });
  it("refuses a delivery intent in offline history before publication", async () => {
    const value = await prospective();
    const artifacts = [
      "offline-client",
      "offline-server",
      "offline-shell",
      "offline-serving-contract",
    ].map((name) => {
      const bytes = new TextEncoder().encode(name);
      return {
        kind: "artifact" as const,
        id: hashCanonicalId("delivery1_b3:", bytes),
        bytes,
      };
    });
    const acknowledgement = canonicalProjectContentAcknowledgement({
      revision: 2,
      attachmentId: "offline-delivery",
      workspace: {
        attachmentId: "offline-delivery",
        bindingIncarnation: 0,
        generation: 1,
        contentId: savedWorkspaceContentIdV2([], []),
      },
      head: value.projected.occurrence.head,
      sources: [],
      assets: [],
      observationProof: { adapter: "test", cursor: "offline" },
    });
    const deliveryIntent = projectDeliveryIntentV4({
      revision: 4,
      head: value.projected.occurrence.head,
      sourceManifestId: value.projected.occurrence.sourceManifestId,
      projectAssetManifestId: value.projected.occurrence.projectAssetManifestId,
      content: { kind: "already-synchronized", acknowledgement },
      normalizedProjectRevisionId: value.projected.occurrence.normalizedProjectRevisionId,
      sourceTarget: sourceTargetFor(value.requestValue),
      clientArtifactId: artifacts[0]!.id,
      serverArtifactId: artifacts[1]!.id,
      browserShellRuntimeId: artifacts[2]!.id,
      servingContractId: artifacts[3]!.id,
    });

    expect(
      await value.history.commit(
        {
          ...value.requestValue,
          sidecars: [...value.requestValue.sidecars, ...artifacts],
          deliveryIntent,
        },
        new AbortController().signal,
      ),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED" }],
      work: { nodesWritten: 0 },
    });
    expect(value.history.accepted()).toBeNull();
    expect(value.store.readCurrentSnapshot()).toBeNull();
  });
  it.each([
    "missing-source-leaf",
    "unrelated-source-path",
    "missing-NF",
    "corrupt-NF",
    "wrong-asset",
  ] as const)("independently refuses %s in the normalized/source/asset closure", async (fault) => {
    const files = {
      revision: 1 as const,
      files: [
        {
          path: "src/a.ts",
          kind: "module" as const,
          bytes: new TextEncoder().encode("export const a = 1"),
        },
      ],
    };
    const images = {
      revision: 1 as const,
      assets: [
        {
          path: "public/a.png",
          bytes: Uint8Array.of(
            0x89,
            0x50,
            0x4e,
            0x47,
            0x0d,
            0x0a,
            0x1a,
            0x0a,
            0,
            0,
            0,
            13,
            0x49,
            0x48,
            0x44,
            0x52,
            1,
          ),
        },
      ],
    };
    const fixture = normalizedFixture(files, images);
    let leaves = fixture.normalizedNodes
      .filter((node) => node.kind === "leaf")
      .map((node) => node.value);
    if (fault === "missing-source-leaf") {
      leaves = leaves.filter((leaf) => leaf.kind !== "module");
    }
    if (fault === "unrelated-source-path") {
      leaves = leaves.map((leaf) =>
        leaf.kind === "module" ? { ...leaf, path: "src/missing.ts" } : leaf,
      );
    }
    if (fault === "wrong-asset") {
      leaves = leaves.map((leaf) =>
        leaf.kind === "asset" ? { ...leaf, contentId: `pa1_b3:${hex(245)}` as const } : leaf,
      );
    }
    const tree = buildNormalizedProjectTreeV2(leaves);
    const revision = normalizedProjectRevisionV2({
      revision: 2,
      normalizationRevision: "nf/2",
      identityCodecRevision: "normalized-project-persistent/3",
      leafCount: leaves.length,
      root: tree.root === null ? null : normalizedProjectRootIdV2(tree.root),
    });
    const value = await prospective(undefined, files, images, {
      revision,
      manifest: derivedProjectManifestV2(revision),
      nodes: tree.nodes,
      material:
        fault === "missing-NF"
          ? []
          : fixture.normalizedMaterial.map((item) =>
              fault === "corrupt-NF" ? { ...item, bytes: Uint8Array.of(1, 2) } : item,
            ),
    });
    expect(
      await value.history.commit(value.requestValue, new AbortController().signal),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED" }],
    });
    expect(value.store.readCurrentSnapshot()).toBeNull();
  });
  it("atomically retains authored-site namespaces", async () => {
    const value = await prospective(sqliteStore({ sessionId: "authored-site-closure" }));
    const h1 = await value.history.commit(value.requestValue, new AbortController().signal);
    if (h1.kind !== "accepted") throw new Error("expected opening");
    const h2 = await value.history.commit(
      await noChangeSuccessor(value, h1, 181),
      new AbortController().signal,
    );
    if (h2.kind !== "accepted") throw new Error("expected successor");
    const root = historyRoot(value.store);
    await value.history.close();
    historyStores.delete(value.store);

    const database = new DatabaseSync(join(root, "history.sqlite"));
    const namespaces = database
      .prepare(`SELECT DISTINCT namespace FROM canonical_objects ORDER BY namespace`)
      .all()
      .map((row) => (row as { namespace: string }).namespace);
    expect(namespaces).toEqual(
      expect.arrayContaining([
        "accepted-history-object",
        "authored-site-roster",
        "project-correspondence",
      ]),
    );
    const closureKinds = database
      .prepare(
        `SELECT object_id, codec, bytes FROM canonical_objects
       WHERE namespace = 'accepted-history-object'`,
      )
      .all()
      .map((row) =>
        row.codec === "accepted-history-reference/2"
          ? JSON.parse(new TextDecoder().decode(row.bytes as Uint8Array))[1]
          : decodeAcceptedHistoryObject(
              (row as { object_id: string }).object_id,
              (row as { bytes: Uint8Array }).bytes,
            ).kind,
      );
    expect(closureKinds).toEqual(
      expect.arrayContaining(["accepted-transition", "authored-site-roster", "correspondence"]),
    );
    database.close();
  });
  it("emits one stable logical checkpoint for empty history", async () => {
    const value = setup();
    const first = await value.history.checkpoint();
    const second = await value.history.checkpoint();
    if (first.kind !== "checkpoint" || second.kind !== "checkpoint")
      throw new Error("expected empty checkpoint");
    expect(second.checkpoint).toEqual(first.checkpoint);
    expect(first.checkpoint).toMatchObject({
      revision: 2,
      checkpointId: expect.stringMatching(/^apci1_b3:/u),
      accepted: null,
      head: null,
      entryId: null,
    });
  });
  it("loads accepted revision and workspace authority from one native selector", async () => {
    const value = await prospective();
    const committed = await value.history.commit(value.requestValue, new AbortController().signal);
    if (committed.kind !== "accepted") throw new Error("expected accepted opening");
    const acknowledgement = canonicalProjectContentAcknowledgement({
      revision: 2,
      attachmentId: "attachment-a",
      workspace: {
        attachmentId: "attachment-a",
        bindingIncarnation: 1,
        generation: 1,
        contentId: savedWorkspaceContentIdV2([], []),
      },
      head: committed.accepted.head,
      sources: [],
      assets: [],
      observationProof: { adapter: "test", cursor: "cursor-a" },
    });
    const loaded = await value.history.loadNativeAcceptedBasis({
      accepted: {
        acceptedRevisionId: committed.accepted.acceptedRevisionId,
        acceptedRecordId: committed.accepted.acceptedRecordId,
      },
      acknowledgement,
    });
    expect(loaded).toMatchObject({
      kind: "loaded",
      value: {
        acceptedRevision: {
          acceptedRecordId: committed.accepted.acceptedRecordId,
        },
        acceptedAuthority: {
          transitions: [],
          cursor: { attachmentId: "attachment-a" },
        },
      },
    });
  });
  it("a restart load takes the record material from object payloads without copying them", async () => {
    const value = await prospective(sqliteStore({ sessionId: "history-payload-views" }));
    const h1 = await value.history.commit(value.requestValue, new AbortController().signal);
    if (h1.kind !== "accepted") throw new Error("expected H1");
    const h2 = await value.history.commit(
      await noChangeSuccessor(value, h1, 165),
      new AbortController().signal,
    );
    if (h2.kind !== "accepted") throw new Error("expected H2");
    await value.history.close();
    const reopened = createAcceptedProjectHistory({ store: reopenStore(value.store) });
    expect((await reopened.recover()).kind).toBe("recovered");
    const { value: loaded, counts } = await counted(() =>
      reopened.loadAcceptedRevision(h2.accepted),
    );
    expect(loaded.kind).toBe("loaded");
    // The kinds `loadRecordMaterial` reads; the manifest projection still copies its own.
    const recordMaterialKinds = [
      "sidecar",
      "normalized-root",
      "prepared-revision",
      "artifact",
      "correspondence",
      "correspondence-part",
      "style-object",
    ];
    expect(
      recordMaterialKinds.map((kind) => counts.get(`history.object-bytes-copied.${kind}`) ?? 0),
    ).toEqual(recordMaterialKinds.map(() => 0));
    expect(counts.get("history.object-bytes-copied.source-manifest")).toBeGreaterThan(0);
    await reopened.close();
  });
  it("a verifying load refuses a retained request sidecar that is not the record's request", async () => {
    const value = await prospective(sqliteStore({ sessionId: "history-mismatched-request" }));
    const h1 = await value.history.commit(value.requestValue, new AbortController().signal);
    if (h1.kind !== "accepted") throw new Error("expected H1");
    const candidate = await noChangeSuccessor(value, h1, 166);
    const h2 = await value.history.commit(candidate, new AbortController().signal);
    if (h2.kind !== "accepted") throw new Error("expected H2");
    await value.history.close();
    const store = reopenStore(value.store);
    // H2's request sidecar reads back as H1's request: a decodable request of another id.
    const h2RequestId = candidate.occurrenceRequest.requestId;
    const h1RequestBytes = encodeProspectiveAcceptedOccurrenceRequestV2(value.request);
    const readVerifiedObject = store.readVerifiedObject.bind(store);
    vi.spyOn(store, "readVerifiedObject").mockImplementation((input) => {
      const read = readVerifiedObject(input);
      if (read?.kind !== "accepted-history-object" || read.object.kind !== "sidecar") return read;
      let requestId: string;
      try {
        requestId = decodeProspectiveAcceptedOccurrenceRequestV2(read.object.bytes).requestId;
      } catch {
        return read;
      }
      if (requestId !== h2RequestId) return read;
      return { ...read, object: { ...read.object, bytes: h1RequestBytes } };
    });
    const reopened = createAcceptedProjectHistory({ store, verifyLoadedMaterial: true });
    expect((await reopened.recover()).kind).toBe("recovered");
    expect(await reopened.loadAcceptedRevision(h2.accepted)).toMatchObject({
      kind: "held",
      diagnostics: [
        { code: "KST_HISTORY_INTEGRITY_FAILED", repair: { params: { reason: "missing-closure" } } },
      ],
    });
    await reopened.close();
  });
  it("a verifying load refuses a normalized node the record's tree does not reach", async () => {
    const value = await prospective(
      sqliteStore({ sessionId: "history-unreachable-normalized" }),
      versionedSource(0),
    );
    const h1 = await value.history.commit(value.requestValue, new AbortController().signal);
    if (h1.kind !== "accepted") throw new Error("expected H1");
    const h2 = (await versionedCommits(value)(1)).committed;
    const h1Entry = value.store.readEntryBySequence(0)!.entry;
    await value.history.close();
    const reopened = createAcceptedProjectHistory({
      store: reopenStore(value.store),
      verifyLoadedMaterial: true,
    });
    expect((await reopened.recover()).kind).toBe("recovered");
    // H2's closure also names H1's normalized objects, which H2's tree replaced: stored, decodable
    // and outside H2's tree.
    type Closure = { objectIds: readonly string[]; read: (id: string) => unknown };
    const internal = reopened as unknown as {
      readRowClosure(row: unknown, report: unknown): Closure;
      validateNormalized(...args: unknown[]): Promise<unknown>;
    };
    const readRowClosure = internal.readRowClosure.bind(reopened);
    vi.spyOn(internal, "readRowClosure").mockImplementation((row, report) => {
      const closure = readRowClosure(row, report);
      if ((row as typeof h1Entry).recordObjectId === h1Entry.recordObjectId) return closure;
      const prior = readRowClosure(h1Entry, report);
      const extra = prior.objectIds.filter(
        (id) =>
          !closure.objectIds.includes(id) &&
          ["normalized-root", "artifact"].includes((prior.read(id) as { kind: string }).kind),
      );
      return { ...closure, objectIds: [...closure.objectIds, ...extra] };
    });
    const validateNormalized = internal.validateNormalized.bind(reopened);
    const refusals: string[] = [];
    vi.spyOn(internal, "validateNormalized").mockImplementation(async (...args) => {
      try {
        return await validateNormalized(...args);
      } catch (error) {
        refusals.push((error as Error).message);
        throw error;
      }
    });
    expect(await reopened.loadAcceptedRevision(h2.accepted)).toMatchObject({
      kind: "held",
      diagnostics: [{ code: "KST_HISTORY_INTEGRITY_FAILED" }],
    });
    expect(refusals).toEqual(["normalized publication contains unreachable nodes"]);
    await reopened.close();
  }, 30_000);
  it("a verifying load refuses part tree links that diverge, an unread tree node and a missing one", async () => {
    const value = await prospective(
      sqliteStore({ sessionId: "history-part-tree-links" }),
      versionedSource(0),
    );
    const h0 = await value.history.commit(value.requestValue, new AbortController().signal);
    if (h0.kind !== "accepted") throw new Error("expected H0");
    const commitVersion = versionedCommits(value);
    await commitVersion(1);
    const h2 = (await commitVersion(2)).committed;
    const h0Entry = value.store.readEntryBySequence(0)!.entry;
    await value.history.close();
    let store = value.store;
    type Object = { kind: string; objectId: string; roots: readonly string[] };
    type Closure = { objectIds: readonly string[]; read: (id: string) => Object | null };
    /** H2's verifying load, its closure changed by `edit`; H0's closure is `prior`. */
    const load = async (edit: (closure: Closure, prior: Closure) => Closure) => {
      store = reopenStore(store);
      const reopened = createAcceptedProjectHistory({ store, verifyLoadedMaterial: true });
      expect((await reopened.recover()).kind).toBe("recovered");
      const internal = reopened as unknown as {
        readRowClosure(row: unknown, report: unknown): Closure;
      };
      const readRowClosure = internal.readRowClosure.bind(reopened);
      vi.spyOn(internal, "readRowClosure").mockImplementation((row, report) => {
        const closure = readRowClosure(row, report);
        if ((row as typeof h0Entry).recordObjectId === h0Entry.recordObjectId) return closure;
        return edit(closure, readRowClosure(h0Entry, report));
      });
      const loaded = await reopened.loadAcceptedRevision(h2.accepted);
      await reopened.close();
      return loaded;
    };
    const refusal = (reason: string) => ({
      kind: "held",
      diagnostics: [{ code: "KST_HISTORY_INTEGRITY_FAILED", repair: { params: { reason } } }],
    });
    const ofKind = (closure: Closure, kind: string) =>
      closure.objectIds.filter((id) => closure.read(id)?.kind === kind);
    expect(await load((closure) => closure)).toMatchObject({ kind: "loaded" });
    // A node whose roots are not its children's objects.
    expect(
      await load((closure) => {
        const node = ofKind(closure, "part-tree-node")[0]!;
        return {
          ...closure,
          read: (id) => {
            const object = closure.read(id);
            return id === node ? { ...object!, roots: object!.roots.slice(1) } : object;
          },
        };
      }),
    ).toMatchObject(refusal("divergent-closure"));
    // A stored node no tree of the record reaches: H0's roster path to the edited module.
    expect(
      await load((closure, prior) => ({
        ...closure,
        objectIds: [
          ...closure.objectIds,
          ...ofKind(prior, "part-tree-node").filter((id) => !closure.objectIds.includes(id)),
        ],
        read: (id) => closure.read(id) ?? prior.read(id),
      })),
    ).toMatchObject(refusal("divergent-closure"));
    // A roster whose root node is absent from the closure.
    expect(
      await load((closure) => {
        const rootNode = closure.read(ofKind(closure, "authored-site-roster")[0]!)!.roots[0]!;
        return { ...closure, objectIds: closure.objectIds.filter((id) => id !== rootNode) };
      }),
    ).toMatchObject(refusal("missing-closure"));
  }, 30_000);
  it("a reopened head's part trees are read by id where they are needed, refusing a missing, corrupt or substituted object there", async () => {
    const value = await prospective(
      sqliteStore({ sessionId: "history-part-tree-reads" }),
      versionedSource(0),
    );
    const h0 = await value.history.commit(value.requestValue, new AbortController().signal);
    if (h0.kind !== "accepted") throw new Error("expected H0");
    const commitVersion = versionedCommits(value);
    const h1 = (await commitVersion(1)).committed;
    await value.history.close();
    let store = reopenStore(value.store);
    /** The root node ids of the head closure's `kind` objects. */
    const rootNodes = (kind: string): string[] => {
      const pending: string[] = [store.readCurrentSnapshot()!.entry.recordObjectId];
      const seen = new Set<string>();
      const roots: string[] = [];
      while (pending.length > 0) {
        const id = pending.pop()!;
        if (seen.has(id)) continue;
        seen.add(id);
        const object = store.readStoredHistoryObject(id)!;
        if (object.kind === kind) {
          const root = store.readStoredHistoryObject(object.roots[0]!)!;
          expect(root.kind).toBe("part-tree-node");
          roots.push(hashCanonicalId("ptn1_b3:", root.bytes));
        }
        pending.push(...object.roots);
      }
      return roots;
    };
    /** `run` against a reopened history whose stored `namespace` rows `ids` are deleted or changed. */
    const damaged = async <T>(
      ids: readonly string[],
      bytes: Uint8Array | null,
      run: (history: ReturnType<typeof createAcceptedProjectHistory>) => Promise<T>,
      namespace = "part-tree-node",
    ): Promise<T> => {
      const database = new DatabaseSync(join(historyRoot(store), "history.sqlite"));
      const where = `WHERE namespace = '${namespace}' AND object_id = ?`;
      const original = ids.map(
        (id) =>
          (
            database.prepare(`SELECT bytes FROM canonical_objects ${where}`).get(id) as {
              bytes: Uint8Array;
            }
          ).bytes,
      );
      for (const id of ids)
        if (bytes === null) database.prepare(`DELETE FROM canonical_objects ${where}`).run(id);
        else database.prepare(`UPDATE canonical_objects SET bytes = ? ${where}`).run(bytes, id);
      store = reopenStore(store);
      const history = createAcceptedProjectHistory({ store });
      expect((await history.recover()).kind).toBe("recovered");
      try {
        return await run(history);
      } finally {
        await history.close();
        ids.forEach((id, index) =>
          database
            .prepare(
              `INSERT OR REPLACE INTO canonical_objects (namespace, object_id, codec, bytes)
               VALUES (?, ?, ?, ?)`,
            )
            .run(namespace, id, `${namespace}/1`, original[index]!),
        );
        database.close();
      }
    };
    const refusal = (reason: string) => ({
      kind: "held",
      diagnostics: [{ code: "KST_HISTORY_INTEGRITY_FAILED", repair: { params: { reason } } }],
    });
    const load = (history: ReturnType<typeof createAcceptedProjectHistory>) =>
      history.loadAcceptedRevision(h1.accepted);
    const correspondenceRoot = rootNodes("correspondence");
    const rosterRoots = rootNodes("authored-site-roster");
    expect([correspondenceRoot.length, rosterRoots.length]).toEqual([1, 2]);
    // The load decodes the correspondence: each of its nodes is read by id and bound to the root.
    expect(await damaged(correspondenceRoot, null, load)).toMatchObject(refusal("missing-closure"));
    expect(await damaged(correspondenceRoot, new TextEncoder().encode("[]"), load)).toMatchObject(
      refusal("corrupt-closure"),
    );
    // Each part is read by the id its entry names and bound to it by its hash.
    const loaded = await damaged([], null, load);
    if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
    const [part, other] = loaded.material.correspondence!.parts.map((value) => value.partId);
    const database = new DatabaseSync(join(historyRoot(store), "history.sqlite"));
    const otherBytes = (
      database
        .prepare(
          `SELECT bytes FROM canonical_objects
           WHERE namespace = 'project-correspondence-part' AND object_id = ?`,
        )
        .get(other!) as { bytes: Uint8Array }
    ).bytes;
    database.close();
    expect(await damaged([part!], null, load, "project-correspondence-part")).toMatchObject(
      refusal("missing-closure"),
    );
    expect(await damaged([part!], otherBytes, load, "project-correspondence-part")).toMatchObject(
      refusal("divergent-closure"),
    );
    // The load does not read the rosters' trees; the next commit reads the head's down the path
    // it changes, from the root.
    expect(await damaged(rosterRoots, null, load)).toMatchObject({ kind: "loaded" });
    await expect(
      damaged(rosterRoots, null, (history) => commitVersion(2, history)),
    ).rejects.toThrow(/KST_HISTORY_INTEGRITY_FAILED.*missing-closure/);
    const repaired = await damaged([], null, (history) => commitVersion(2, history));
    expect(repaired.committed.kind).toBe("accepted");
  }, 30_000);
  it("loads acknowledged H1 and accepted H2 from one restarted SQLite snapshot", async () => {
    const value = await prospective(
      sqliteStore({
        sessionId: "history-v2-native-h2",
      }),
    );
    const h1 = await value.history.commit(value.requestValue, new AbortController().signal);
    if (h1.kind !== "accepted") throw new Error("expected H1");
    const acknowledgement = canonicalProjectContentAcknowledgement({
      revision: 2,
      attachmentId: "attachment-h1",
      workspace: {
        attachmentId: "attachment-h1",
        bindingIncarnation: 1,
        generation: 1,
        contentId: savedWorkspaceContentIdV2([], []),
      },
      head: h1.accepted.head,
      sources: [],
      assets: [],
      observationProof: { adapter: "test", cursor: "cursor-h1" },
    });
    const h2 = await value.history.commit(
      await noChangeSuccessor(value, h1, 164),
      new AbortController().signal,
    );
    if (h2.kind !== "accepted") throw new Error("expected H2");
    await value.history.close();
    const reopened = createAcceptedProjectHistory({
      store: reopenStore(value.store),
    });
    expect(await reopened.recover()).toMatchObject({
      kind: "recovered",
      accepted: { acceptedRecordId: h2.accepted.acceptedRecordId },
    });
    expect(
      await reopened.loadNativeAcceptedBasis({
        accepted: {
          acceptedRevisionId: h2.accepted.acceptedRevisionId,
          acceptedRecordId: h2.accepted.acceptedRecordId,
        },
        acknowledgement,
      }),
    ).toMatchObject({
      kind: "loaded",
      value: {
        acceptedRevision: { acceptedRecordId: h2.accepted.acceptedRecordId },
        acceptedAuthority: {
          cursor: {
            floor: { acceptedRevisionId: h1.accepted.acceptedRevisionId },
          },
          transitions: [{ kind: "successor" }],
        },
      },
    });
    const authority = await reopened.loadAcceptedTransitionAuthority({
      head: h2.accepted.head,
      sourceManifestId: h2.accepted.sourceManifestId,
      projectAssetManifestId: h2.accepted.projectAssetManifestId,
      normalizedProjectRevisionId: h2.accepted.normalizedProjectRevisionId,
      acceptedRevisionId: h2.accepted.acceptedRevisionId,
    });
    expect(authority).toMatchObject({
      kind: "loaded",
      value: { acceptedRecordId: h2.accepted.acceptedRecordId },
      transition: {
        kind: "successor",
        correspondenceId: h2.accepted.authoredSites.correspondenceId,
      },
      work: {
        sourceBlobsRead: 0,
        assetBlobsRead: 0,
        analysisPagesRead: 0,
      },
    });
  }, 30_000);
  describe("asset bytes one save records", () => {
    const text = (path: string, length: number, fill: number) => ({
      path,
      bytes: new Uint8Array(length).fill(fill),
    });
    /** An incompressible PNG: its signature and IHDR tag, then xorshift bytes the store keeps raw. */
    const png = (path: string, length: number, seed: number) => {
      const bytes = new Uint8Array(length);
      let state = seed;
      for (let index = 0; index < length; index += 1) {
        state = (state ^ (state << 13)) >>> 0;
        state = (state ^ (state >>> 17)) >>> 0;
        state = (state ^ (state << 5)) >>> 0;
        bytes[index] = state & 0xff;
      }
      bytes.set([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52,
      ]);
      return { path, bytes };
    };
    const signal = new AbortController().signal;
    const MAX = 16 * 1024 * 1024;
    /** The history file's size once its connection closed and SQLite folded its WAL into it. */
    const historyFileBytes = (store: SqliteAcceptedHistoryStore) =>
      statSync(join(historyRoot(store), "history.sqlite")).size;

    it("measures each style object against the same envelope", async () => {
      const value = await prospective(undefined, source, { revision: 1, assets: [] });
      const prepared = value.requestValue.prepared;
      // An object envelope holds the domain, the kind `style-object`, an empty root list and the payload.
      const fits = MAX - acceptedHistoryObjectEnvelopeBytesV1("style-object", 0, 0);
      expect(
        saveHistoryObjectRefusalV1(prepared, [{ kind: "artifact", byteLength: fits }]),
      ).toBeUndefined();
      expect(
        saveHistoryObjectRefusalV1(prepared, [
          { kind: "evidence", byteLength: 10 },
          { kind: "artifact", byteLength: fits + 1 },
        ]),
      ).toEqual({
        code: "KST_PROJECT_TOO_LARGE",
        fault: "user",
        message: `the style artifact needs ${MAX + 1} bytes in one history record, over the ${MAX}-byte limit; reduce the project's styles`,
        repair: {
          id: "reduce-or-split-project",
          params: { axis: "style-object-bytes", limit: MAX, actual: MAX + 1 },
        },
      });
    });

    it("records one asset of exactly the per-file limit", async () => {
      const { fileBytes } = PROJECT_ASSET_LIMITS_V2;
      // The limit is the payload of the asset's own object, the one object that holds its bytes.
      expect(acceptedHistoryObjectEnvelopeBytesV1("asset", 0, fileBytes)).toBe(MAX);
      const value = await prospective(undefined, source, {
        revision: 1,
        assets: [text("public/big.txt", fileBytes, 0x61)],
      });
      expect(saveHistoryObjectRefusalV1(value.requestValue.prepared, [])).toBeUndefined();
      expect(await value.history.commit(value.requestValue, signal)).toMatchObject({
        kind: "accepted",
      });
    }, 60_000);

    it("refuses a decoded request that adds an asset: only the issued request carries its bytes", async () => {
      const added = [text("public/a.txt", 16, 0x61)];
      const opening = setup(undefined, source, { revision: 1, assets: added });
      // Decoded from its bytes, the request names the asset by content id and holds no bytes.
      const decoded = decodeProspectiveAcceptedOccurrenceRequestV2(
        encodeProspectiveAcceptedOccurrenceRequestV2(opening.request),
      );
      expect(decoded).toEqual(opening.request);
      const refused = {
        kind: "held",
        diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED" }],
      };
      expect(await opening.history.projectOccurrence(decoded, signal)).toMatchObject(refused);

      // A successor that adds an asset, the same.
      const value = await prospective(undefined, source, { revision: 1, assets: [] });
      const first = await value.history.commit(value.requestValue, signal);
      if (first.kind !== "accepted") throw new Error(JSON.stringify(first));
      const next = normalizedFixture(source, { revision: 1, assets: added });
      const successor = prospectiveAcceptedOccurrenceRequestV2({
        revision: 2,
        kind: "successor",
        from: { head: first.accepted.head, acceptedRevisionId: first.accepted.acceptedRevisionId },
        sourceDelta: {
          revision: 1,
          fromSourceManifestId: first.accepted.sourceManifestId,
          mutations: [],
        },
        assetDelta: {
          revision: 1,
          fromAssetManifestId: first.accepted.projectAssetManifestId,
          mutations: [{ path: added[0]!.path, before: null, after: { bytes: added[0]!.bytes } }],
        },
        normalizedProjectRevisionId: next.normalized.normalizedProjectRevisionId,
        headProjectId: next.normalized.normalizedProjectRevisionId,
      });
      expect(
        await value.history.projectOccurrence(
          decodeProspectiveAcceptedOccurrenceRequestV2(
            encodeProspectiveAcceptedOccurrenceRequestV2(successor),
          ),
          signal,
        ),
      ).toMatchObject(refused);
      // The issued request projects.
      expect(await value.history.projectOccurrence(successor, signal)).toMatchObject({
        kind: "projected",
      });
    });

    it("records each asset once, so one save holds 30 MB of assets and replays them exactly", async () => {
      const store = sqliteStore({ sessionId: "history-asset-bytes-once" });
      const before = historyFileBytes(store);
      const mb15 = 15_000_000;
      const opening = [png("public/a.png", mb15, 1), png("public/b.png", mb15, 2)];
      // A first save of both: each asset is its own `asset` object; the request, the prepared
      // revision that embeds it, and the request sidecar name them by content id.
      const value = await prospective(store, source, { revision: 1, assets: opening });
      expect(saveHistoryObjectRefusalV1(value.requestValue.prepared, [])).toBeUndefined();
      expect(value.request.kind === "opening" && value.request.assets).toEqual(
        opening.map((asset) => ({
          path: asset.path,
          contentId: projectAssetContentIdV1(asset.bytes),
          byteLength: mb15,
          mimeType: "image/png",
        })),
      );
      expect(encodePreparedRevisionV3(value.requestValue.prepared).byteLength).toBeLessThan(
        64 * 1024,
      );
      const first = await value.history.commit(value.requestValue, signal);
      if (first.kind !== "accepted") throw new Error(JSON.stringify(first));
      // Projection writes the asset objects; the commit writes the rest of the record.
      const firstWritten = value.projected.work.bytesWritten + first.work.bytesWritten;
      expect(firstWritten).toBeGreaterThan(2 * mb15);
      expect(firstWritten).toBeLessThan(2 * mb15 + 1_000_000);

      // A successor that changes both in one save records the two new assets once each.
      const changed = [png("public/a.png", mb15, 3), png("public/b.png", mb15, 4)];
      const next = normalizedFixture(source, { revision: 1, assets: changed });
      const request = prospectiveAcceptedOccurrenceRequestV2({
        revision: 2,
        kind: "successor",
        from: { head: first.accepted.head, acceptedRevisionId: first.accepted.acceptedRevisionId },
        sourceDelta: {
          revision: 1,
          fromSourceManifestId: first.accepted.sourceManifestId,
          mutations: [],
        },
        assetDelta: {
          revision: 1,
          fromAssetManifestId: first.accepted.projectAssetManifestId,
          mutations: changed.map((asset, index) => ({
            path: asset.path,
            before: {
              contentId: projectAssetContentIdV1(opening[index]!.bytes),
              byteLength: mb15,
              mimeType: "image/png",
            },
            after: { bytes: asset.bytes },
          })),
        },
        normalizedProjectRevisionId: next.normalized.normalizedProjectRevisionId,
        headProjectId: next.normalized.normalizedProjectRevisionId,
      });
      const projected = await value.history.projectOccurrence(request, signal);
      if (projected.kind !== "projected") throw new Error("expected the second projection");
      const second = await value.history.commit(
        acceptedMaterial(
          {
            ...value,
            normalized: next.normalized,
            manifest: next.manifest,
            normalizedNodes: next.normalizedNodes,
            normalizedMaterial: next.normalizedMaterial,
            authoredSiteProject: next.authoredSiteProject,
          },
          request,
          projected,
          `pci1_b3:${hex(248)}`,
        ),
        signal,
      );
      if (second.kind !== "accepted") throw new Error(JSON.stringify(second));
      const secondWritten = projected.work.bytesWritten + second.work.bytesWritten;
      expect(secondWritten).toBeGreaterThan(2 * mb15);
      expect(secondWritten).toBeLessThan(2 * mb15 + 1_000_000);
      await value.history.close();
      // The file grew by the four assets once each (about 60 MB), not two or three times that.
      const growth = historyFileBytes(store) - before;
      expect(growth).toBeGreaterThan(4 * mb15);
      expect(growth).toBeLessThan(4 * mb15 + 4_000_000);

      // A verifying reopen reads each revision's assets back from their `asset` objects, exactly.
      const reopenedStore = reopenStore(store);
      const reopened = createAcceptedProjectHistory({
        store: reopenedStore,
        verifyLoadedMaterial: true,
      });
      expect((await reopened.recover()).kind).toBe("recovered");
      for (const [accepted, expected] of [
        [first.accepted, opening],
        [second.accepted, changed],
      ] as const) {
        const loaded = await reopened.loadAcceptedRevision(accepted);
        if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
        expect(
          loaded.material.assets.assets.map((asset) => ({
            path: asset.path,
            same: Buffer.from(asset.bytes).equals(
              Buffer.from(expected.find((row) => row.path === asset.path)!.bytes),
            ),
          })),
        ).toEqual(expected.map((asset) => ({ path: asset.path, same: true })));
      }
      await reopened.close();
      reopenedStore.close();

      // An asset object the record names is gone: the load refuses, coded, instead of an empty file.
      const assetObjectId = sqliteAcceptedHistoryObject({
        kind: "asset",
        roots: [],
        bytes: changed[0]!.bytes,
      }).objectId;
      const database = new DatabaseSync(join(historyRoot(store), "history.sqlite"));
      expect(
        database
          .prepare(
            `DELETE FROM canonical_objects
             WHERE namespace = 'accepted-history-object' AND object_id = ?`,
          )
          .run(assetObjectId).changes,
      ).toBe(1);
      database.close();
      const damaged = createAcceptedProjectHistory({ store: reopenStore(reopenedStore) });
      const recovered = await damaged.recover();
      const load =
        recovered.kind === "recovered"
          ? await damaged.loadAcceptedRevision(second.accepted)
          : recovered;
      expect(load).toMatchObject({
        kind: "held",
        diagnostics: [
          {
            code: "KST_HISTORY_INTEGRITY_FAILED",
            repair: { params: { reason: "missing-closure" } },
          },
        ],
      });
      await damaged.close();
    }, 120_000);
  });
  it("cold-loads a historical selector and head with roots different from current", async () => {
    const encoder = new TextEncoder();
    const png = (tail: number) =>
      Uint8Array.of(
        0x89,
        0x50,
        0x4e,
        0x47,
        0x0d,
        0x0a,
        0x1a,
        0x0a,
        0,
        0,
        0,
        13,
        0x49,
        0x48,
        0x44,
        0x52,
        tail,
      );
    const h1Source = {
      revision: 1 as const,
      files: [
        {
          path: "src/a.ts",
          kind: "module" as const,
          bytes: encoder.encode("export const a = 1"),
        },
      ],
    };
    const h1Assets = {
      revision: 1 as const,
      assets: [{ path: "public/a.png", bytes: png(1) }],
    };
    const value = await prospective(
      sqliteStore({ sessionId: "historical-roots" }),
      h1Source,
      h1Assets,
    );
    const h1 = await value.history.commit(value.requestValue, new AbortController().signal);
    if (h1.kind !== "accepted") throw new Error("expected H1");

    const h2Source = {
      revision: 1 as const,
      files: [
        h1Source.files[0]!,
        {
          path: "src/b.ts",
          kind: "module" as const,
          bytes: encoder.encode("export const b = 2"),
        },
      ],
    };
    const h2Assets = {
      revision: 1 as const,
      assets: [{ path: "public/a.png", bytes: png(2) }],
    };
    const nextFixture = normalizedFixture(h2Source, h2Assets);
    const nextState = {
      ...value,
      normalized: nextFixture.normalized,
      manifest: nextFixture.manifest,
      normalizedNodes: nextFixture.normalizedNodes,
      normalizedMaterial: nextFixture.normalizedMaterial,
      authoredSiteProject: nextFixture.authoredSiteProject,
    };
    const beforeAsset = savedProjectAssetV1(h1Assets.assets[0]!.path, h1Assets.assets[0]!.bytes);
    const h2Request = prospectiveAcceptedOccurrenceRequestV2({
      revision: 2,
      kind: "successor",
      from: {
        head: h1.accepted.head,
        acceptedRevisionId: h1.accepted.acceptedRevisionId,
      },
      sourceDelta: {
        revision: 1,
        fromSourceManifestId: h1.accepted.sourceManifestId,
        mutations: [
          {
            path: "src/b.ts",
            before: null,
            after: { kind: "module", bytes: h2Source.files[1]!.bytes },
          },
        ],
      },
      assetDelta: {
        revision: 1,
        fromAssetManifestId: h1.accepted.projectAssetManifestId,
        mutations: [
          {
            path: beforeAsset.path,
            before: {
              contentId: beforeAsset.contentId,
              byteLength: beforeAsset.byteLength,
              mimeType: beforeAsset.mimeType,
            },
            after: { bytes: h2Assets.assets[0]!.bytes },
          },
        ],
      },
      normalizedProjectRevisionId: nextFixture.normalized.normalizedProjectRevisionId,
      headProjectId: nextFixture.normalized.normalizedProjectRevisionId,
    });
    const h2Projection = await value.history.projectOccurrence(
      h2Request,
      new AbortController().signal,
    );
    if (h2Projection.kind !== "projected") throw new Error("expected H2 projection");
    const h2 = await value.history.commit(
      acceptedMaterial(nextState, h2Request, h2Projection, `pci1_b3:${hex(246)}`),
      new AbortController().signal,
    );
    if (h2.kind !== "accepted") throw new Error("expected H2");
    expect(h2.accepted.sourceManifestId).not.toBe(h1.accepted.sourceManifestId);
    expect(h2.accepted.projectAssetManifestId).not.toBe(h1.accepted.projectAssetManifestId);
    expect(h2.accepted.normalizedProjectRevisionId).not.toBe(
      h1.accepted.normalizedProjectRevisionId,
    );

    const h1Sources = [
      {
        canonicalPath: "src/a.ts",
        contentHash: await sourceContentHash(h1Source.files[0]!.bytes),
        blobRef: "blob:src/a.ts",
      },
    ];
    const h1CanonicalAssets = [
      savedProjectAssetV1(h1Assets.assets[0]!.path, h1Assets.assets[0]!.bytes),
    ];
    const acknowledgement = canonicalProjectContentAcknowledgement({
      revision: 2,
      attachmentId: "historical-attachment",
      workspace: {
        attachmentId: "historical-attachment",
        bindingIncarnation: 1,
        generation: 1,
        contentId: savedWorkspaceContentIdV2(
          h1Sources.map(({ canonicalPath, contentHash }) => ({
            canonicalPath,
            contentHash,
          })),
          h1CanonicalAssets.map(({ path, contentId, byteLength, mimeType }) => ({
            path,
            contentId,
            byteLength,
            mimeType,
          })),
        ),
      },
      head: h1.accepted.head,
      sources: h1Sources,
      assets: h1CanonicalAssets.map(({ path, contentId, byteLength, mimeType }) => ({
        path,
        contentId,
        byteLength,
        mimeType,
        blobRef: `blob:${path}`,
      })),
      observationProof: { adapter: "test", cursor: "historical-H1" },
    });

    await value.history.close();
    let store = reopenStore(value.store);
    let cold = createAcceptedProjectHistory({ store });
    const loaded = await cold.loadAcceptedRevision(h1.accepted);
    expect(loaded).toMatchObject({ kind: "loaded", value: h1.accepted });
    if (loaded.kind !== "loaded") throw new Error("expected historical load");
    expect(loaded.material.source).toEqual({ ...h1Source, dependencies: [] });
    expect(loaded.material.assets).toEqual(h1Assets);

    await cold.close();
    store = reopenStore(store);
    cold = createAcceptedProjectHistory({ store });
    const paths = await cold.readSourcePaths(h1.accepted, ["src/a.ts"]);
    expect(paths).toMatchObject({ kind: "loaded", value: h1.accepted });
    if (paths.kind !== "loaded") throw new Error("expected historical paths");
    expect(paths.files[0]!.bytes).toEqual(h1Source.files[0]!.bytes);

    await cold.close();
    store = reopenStore(store);
    cold = createAcceptedProjectHistory({ store });
    expect(
      await cold.loadNativeAcceptedBasis({
        accepted: h2.accepted,
        acknowledgement,
      }),
    ).toMatchObject({
      kind: "loaded",
      value: {
        acceptedRevision: h2.accepted,
        acceptedAuthority: {
          cursor: {
            floor: { acceptedRevisionId: h1.accepted.acceptedRevisionId },
            tail: { acceptedRevisionId: h2.accepted.acceptedRevisionId },
          },
          transitions: [{ kind: "successor" }],
        },
      },
    });
  }, 30_000);
  it("answers a loaded revision's dependency content ids from its retained tree, after a restart too", async () => {
    const encoder = new TextEncoder();
    const dependency = (path: string, text: string) =>
      Object.freeze({ path, kind: "dependency" as const, bytes: encoder.encode(text) });
    const lock = dependency("pnpm-lock.yaml", "lockfileVersion: '9.0'\npackages: {}\n");
    const manifest = dependency("package.json", '{"dependencies":{"karst":"1.0.0"}}');
    const source = {
      revision: 1 as const,
      files: [
        { path: "src/a.ts", kind: "module" as const, bytes: encoder.encode("export const a = 1") },
      ],
      dependencies: [lock, manifest],
    };
    sourceHashProbe.texts.length = 0;
    const value = await prospective(sqliteStore({ sessionId: "dependency-content-ids" }), source, {
      revision: 1 as const,
      assets: [],
    });
    const h1 = await value.history.commit(value.requestValue, new AbortController().signal);
    if (h1.kind !== "accepted") throw new Error("expected H1");
    const expected = new Map([
      [lock.path, await projectSourceContentId(lock.bytes)],
      [manifest.path, await projectSourceContentId(manifest.bytes)],
    ]);
    expect(value.history.retainedDependencyContentIds(h1.accepted.sourceManifestId)).toEqual(
      expected,
    );
    // Acknowledgement hashes cover authored files only, at the opening and on the head's load.
    const dependencyTexts = [lock, manifest].map((file) => new TextDecoder().decode(file.bytes));
    const hashedDependencies = () =>
      sourceHashProbe.texts.filter((text) => dependencyTexts.includes(text));
    expect(hashedDependencies()).toEqual([]);
    await value.history.close();
    const restarted = createAcceptedProjectHistory({ store: reopenStore(value.store) });
    expect((await restarted.recover()).kind).toBe("recovered");
    // Before a load nothing is retained; the head's full load retains its tree.
    expect(restarted.retainedDependencyContentIds(h1.accepted.sourceManifestId)).toBeNull();
    sourceHashProbe.texts.length = 0;
    expect((await restarted.loadAcceptedRevision(h1.accepted)).kind).toBe("loaded");
    expect(restarted.retainedDependencyContentIds(h1.accepted.sourceManifestId)).toEqual(expected);
    expect(sourceHashProbe.texts).toContain("export const a = 1");
    expect(hashedDependencies()).toEqual([]);
    await restarted.close();
  }, 30_000);
  it("detached evidence refuses a missing record, closure object or durable object, and another head", async () => {
    const value = await prospective(sqliteStore({ sessionId: "detached-evidence-tamper" }));
    const h1 = await value.history.commit(value.requestValue, new AbortController().signal);
    if (h1.kind !== "accepted") throw new Error("expected H1");
    const h2 = await value.history.commit(
      await noChangeSuccessor(value, h1, 249),
      new AbortController().signal,
    );
    if (h2.kind !== "accepted") throw new Error("expected H2");
    await value.history.close();
    const reader = await openAcceptedProjectHistoryReadOnlyInternal(historyRoot(value.store));
    const selector = {
      head: h2.accepted.head,
      acceptedRevisionId: h2.accepted.acceptedRevisionId,
      acceptedRecordId: h2.accepted.acceptedRecordId,
    };
    const evidence = await reader.loadEvidence(selector);
    await reader.close();
    expect(evidence.records).toHaveLength(2);
    expect(evidence.durableObjects.length).toBeGreaterThan(0);
    await expect(verifyAcceptedHistoryEvidence(evidence)).resolves.toMatchObject({
      accepted: { acceptedRecordId: h2.accepted.acceptedRecordId },
    });
    // Without record 0, its objects are no longer reachable from the retained records.
    await expect(
      verifyAcceptedHistoryEvidence({ ...evidence, records: evidence.records.slice(1) }),
    ).rejects.toThrow("unreachable closure object");
    await expect(
      verifyAcceptedHistoryEvidence({ ...evidence, objects: evidence.objects.slice(1) }),
    ).rejects.toThrow("missing closure object");
    await expect(
      verifyAcceptedHistoryEvidence({
        ...evidence,
        durableObjects: evidence.durableObjects.slice(1),
      }),
    ).rejects.toThrow("durable object roster disagrees with closure");
    await expect(
      verifyAcceptedHistoryEvidence({
        ...evidence,
        selector: { ...selector, head: { ...selector.head, seq: selector.head.seq + 1 } },
      }),
    ).rejects.toThrow("final selector disagrees with WAL");
  }, 30_000);
  it("full H3 evidence refuses an unrelated canonical accepted record in H2", async () => {
    const value = await prospective(
      sqliteStore({
        sessionId: "historical-accepted-record",
      }),
    );
    const h1 = await value.history.commit(value.requestValue, new AbortController().signal);
    if (h1.kind !== "accepted") throw new Error("expected H1");
    const h2 = await value.history.commit(
      await noChangeSuccessor(value, h1, 247),
      new AbortController().signal,
    );
    if (h2.kind !== "accepted") throw new Error("expected H2");
    const h3 = await value.history.commit(
      await noChangeSuccessor(value, h2, 248),
      new AbortController().signal,
    );
    if (h3.kind !== "accepted") throw new Error("expected H3");

    const h2Snapshot = value.store.readEntryBySequence(1);
    if (h2Snapshot === null) throw new Error("expected retained H2 entry");
    const h2RecordObjectId = h2Snapshot.entry.recordObjectId;
    const retained = value.store.readVerifiedObject({
      namespace: "accepted-history-object",
      objectId: h2RecordObjectId,
      codec: "accepted-history-object/1",
    });
    if (
      retained?.kind !== "accepted-history-object" ||
      retained.object.kind !== "accepted-record"
    ) {
      throw new Error("expected H2 accepted-record object");
    }
    const unrelatedPayload = encodeAcceptedProjectRevisionV3(h1.accepted);
    const unrelatedRecord = sqliteAcceptedHistoryObject({
      kind: "accepted-record",
      roots: retained.object.roots,
      bytes: unrelatedPayload,
    });
    const rewrittenH2 = createFinalAcceptedHistoryWalEntryV3({
      ...h2Snapshot.entry,
      recordObjectId: unrelatedRecord.objectId,
    });
    await value.history.close();
    const reader = await openAcceptedProjectHistoryReadOnlyInternal(historyRoot(value.store));
    const evidence = await reader.loadEvidence({
      head: h3.accepted.head,
      acceptedRevisionId: h3.accepted.acceptedRevisionId,
      acceptedRecordId: h3.accepted.acceptedRecordId,
    });
    await reader.close();
    await expect(
      verifyAcceptedHistoryEvidence({
        ...evidence,
        records: evidence.records.map((record, sequence) =>
          sequence === 1
            ? {
                recordId: record.recordId,
                bytes: encodeFinalAcceptedHistoryWalEntryV3(rewrittenH2),
              }
            : record,
        ),
        objects: evidence.objects.map((object) =>
          object.objectId === h2RecordObjectId
            ? {
                revision: 1,
                kind: "accepted-record",
                objectId: unrelatedRecord.objectId,
                roots: retained.object.roots,
                bytes: unrelatedPayload,
              }
            : object,
        ),
        // The entry reads its record from the object it names, which H2's assessment refuses.
      }),
    ).rejects.toThrow("admission proof and assessment do not correspond");
  }, 30_000);
  it("rejects an assessment bound to another prepared revision", async () => {
    const value = await prospective();
    const assessment = admissionAssessmentV2({
      ...value.requestValue.assessment,
      preparedId: `prep3_b3:${hex(139)}`,
    } as never);
    if (assessment.outcome !== "allow") throw new Error("expected allow assessment");
    expect(
      await value.history.commit(
        { ...value.requestValue, assessment },
        new AbortController().signal,
      ),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED" }],
    });
  });
  it.each([
    {
      name: "missing object",
      mutate: (style: ReturnType<typeof styleMaterial>) => ({
        ...style.publication,
        objects: style.publication.objects.slice(1),
      }),
    },
    {
      name: "extra object",
      mutate: (style: ReturnType<typeof styleMaterial>) => ({
        ...style.publication,
        objects: [...style.publication.objects, style.publication.objects[0]!],
      }),
    },
    {
      name: "state id mismatch",
      mutate: (style: ReturnType<typeof styleMaterial>) => ({
        ...style.publication,
        acceptedStyleStateId: `ass1_b3:${hex(143)}` as const,
      }),
    },
    {
      name: "accumulator cross-reference mismatch",
      mutate: (style: ReturnType<typeof styleMaterial>) => {
        const accumulator = styleCandidateAccumulatorV1({
          revision: 1,
          epochId: style.values.epoch.epochId,
          candidates: ["block"],
        });
        return {
          ...style.publication,
          objects: style.publication.objects.map((object) =>
            object.id === style.values.accumulator.accumulatorId
              ? {
                  id: accumulator.accumulatorId,
                  bytes: encodeStyleCandidateAccumulatorV1(accumulator),
                }
              : object,
          ),
        };
      },
    },
  ])("rejects a canonical style closure with $name", async ({ mutate }) => {
    const value = await prospective();
    const style = styleMaterial(value.normalized.normalizedProjectRevisionId);
    const candidate = acceptedMaterial(value, value.request, value.projected, undefined, style);
    const attempt = await value.history.commit(
      { ...candidate, stylePublication: mutate(style) },
      new AbortController().signal,
    );
    expect(attempt).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED" }],
    });
  });
  it("accepts repeated authentic no-addition style publications without trusting mutable or substituted carriers", async () => {
    const value = await prospective();
    const style = authenticStyleHarness();
    const openingStyle = await style.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: value.normalized.normalizedProjectRevisionId,
        corpus: style.selected,
      },
      new AbortController().signal,
    );
    if (openingStyle.kind !== "prepared") throw new Error("expected opening style preparation");
    const openingMaterial = authenticStyleMaterial(openingStyle.value);
    const exposedOpeningBytes = openingMaterial.publication.objects[2]!.bytes;
    exposedOpeningBytes.fill(0);
    const openingCandidate = acceptedMaterial(
      value,
      value.request,
      value.projected,
      undefined,
      openingMaterial,
    );
    const openingSettlement = await style.provider.bindSettlement(
      openingStyle.value.settlement,
      openingCandidate.prepared.preparedId,
    );
    if (openingSettlement.kind !== "bound")
      throw new Error("expected bound opening style settlement");
    const opening = await value.history.commit(openingCandidate, new AbortController().signal);
    if (opening.kind !== "accepted") throw new Error("expected style opening");
    expect(
      await style.provider.settle(openingSettlement.value, {
        kind: "committed",
        preparedRevisionId: openingCandidate.prepared.preparedId,
        acceptedRevisionId: opening.accepted.acceptedRevisionId,
      }),
    ).toMatchObject({ kind: "settled" });

    let accepted = opening;
    let acceptedStyle: AcceptedColdStyleMaterialV1 = Object.freeze({
      acceptedRevisionId: opening.accepted.acceptedRevisionId,
      acceptedRecordId: opening.accepted.acceptedRecordId,
      ...openingStyle.value.material,
    });
    for (const ordinal of [199, 200]) {
      const warm = await style.provider.prepareWarm(
        {
          normalizedProjectRevisionId: value.normalized.normalizedProjectRevisionId,
          corpus: style.selected,
          accepted: acceptedStyle,
          changedSourcePaths: [],
          changedAssetPaths: [],
        },
        new AbortController().signal,
      );
      if (warm.kind !== "prepared")
        throw new Error(`expected no-addition warm style preparation: ${JSON.stringify(warm)}`);
      expect(warm.work).toMatchObject({
        candidateAdditions: 0,
        tailwindBuilds: 0,
        lightningPasses: 0,
      });
      const warmMaterial = authenticStyleMaterial(warm.value);
      const candidate = await noChangeSuccessor(value, accepted, ordinal, warmMaterial);
      const settlement = await style.provider.bindSettlement(
        warm.value.settlement,
        candidate.prepared.preparedId,
      );
      if (settlement.kind !== "bound") throw new Error("expected bound warm style settlement");

      if (ordinal === 199) {
        const corruptedBytes = warmMaterial.publication.objects[2]!.bytes;
        corruptedBytes[0] ^= 1;
        const substituted = {
          ...warmMaterial.publication,
          objects: warmMaterial.publication.objects.map((object, index) =>
            index === 2 ? { id: object.id, bytes: corruptedBytes } : object,
          ),
        };
        expect(
          await value.history.commit(
            { ...candidate, stylePublication: substituted },
            new AbortController().signal,
          ),
        ).toMatchObject({
          kind: "refused",
          diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED" }],
        });

        const foreign = authenticStyleHarness();
        const foreignNormalizedProjectRevisionId = normalizedFixture(
          {
            revision: 1,
            files: [
              {
                path: "src/foreign.ts",
                kind: "module",
                bytes: new TextEncoder().encode("export const foreign = 1"),
              },
            ],
          },
          assets,
        ).normalized.normalizedProjectRevisionId;
        const foreignStyle = await foreign.provider.prepare(
          {
            kind: "opening",
            normalizedProjectRevisionId: foreignNormalizedProjectRevisionId,
            corpus: foreign.selected,
          },
          new AbortController().signal,
        );
        if (foreignStyle.kind !== "prepared") throw new Error("expected foreign style preparation");
        const foreignCandidate = await noChangeSuccessor(
          value,
          accepted,
          ordinal,
          authenticStyleMaterial(foreignStyle.value),
        );
        expect(
          await value.history.commit(foreignCandidate, new AbortController().signal),
        ).toMatchObject({
          kind: "refused",
          diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED" }],
        });

        const exposedWarmBytes = warmMaterial.publication.objects[2]!.bytes;
        exposedWarmBytes.fill(0);
      }

      const committed = await value.history.commit(candidate, new AbortController().signal);
      if (committed.kind !== "accepted")
        throw new Error("expected authentic warm style acceptance");
      expect(
        await style.provider.settle(settlement.value, {
          kind: "committed",
          preparedRevisionId: candidate.prepared.preparedId,
          acceptedRevisionId: committed.accepted.acceptedRevisionId,
        }),
      ).toMatchObject({ kind: "settled" });
      accepted = committed;
      acceptedStyle = Object.freeze({
        acceptedRevisionId: committed.accepted.acceptedRevisionId,
        acceptedRecordId: committed.accepted.acceptedRecordId,
        ...warm.value.material,
      });
    }
  });
  it("retains distinct canonical style roots across an A-B-A history", async () => {
    const value = await prospective();
    const styleA = styleMaterial(value.normalized.normalizedProjectRevisionId);
    const opening = await value.history.commit(
      acceptedMaterial(value, value.request, value.projected, undefined, styleA),
      new AbortController().signal,
    );
    if (opening.kind !== "accepted") throw new Error("expected opening");
    const styleB = styleMaterial(
      value.normalized.normalizedProjectRevisionId,
      1,
      styleA.binding.prospectiveAccumulatorId,
    );
    const second = await value.history.commit(
      await noChangeSuccessor(value, opening, 144, styleB),
      new AbortController().signal,
    );
    if (second.kind !== "accepted") throw new Error("expected successor B");
    const finalA = styleMaterial(
      value.normalized.normalizedProjectRevisionId,
      2,
      styleB.binding.prospectiveAccumulatorId,
    );
    const third = await value.history.commit(
      await noChangeSuccessor(value, second, 145, finalA),
      new AbortController().signal,
    );
    if (third.kind !== "accepted") throw new Error("expected successor A");
    expect(opening.accepted.normalizedProjectRevisionId).toBe(
      third.accepted.normalizedProjectRevisionId,
    );
    expect(opening.accepted.styleRoot?.acceptedStyleStateId).not.toBe(
      third.accepted.styleRoot?.acceptedStyleStateId,
    );
    expect(styleA.values.artifact.cssContentId).toBe(finalA.values.artifact.cssContentId);
    const checkpoint = await value.history.checkpoint();
    expect(checkpoint).toMatchObject({
      kind: "checkpoint",
      checkpoint: {
        accepted: {
          acceptedRevisionId: third.accepted.acceptedRevisionId,
          acceptedRecordId: third.accepted.acceptedRecordId,
        },
      },
    });
    const created = await value.history.mutateHistory("export-create", {
      kind: "create-milestone",
      title: "Original group",
    });
    const milestoneId = (created.value as { id: string }).id;
    await value.history.mutateHistory("export-annotate", {
      kind: "annotate-revision",
      selector: {
        acceptedRevisionId: opening.accepted.acceptedRevisionId,
        acceptedRecordId: opening.accepted.acceptedRecordId,
      },
      expectedVersion: 0,
      metadata: { title: "Edited opening", milestoneId },
    });
    await value.history.mutateHistory("export-delete", {
      kind: "delete-milestone",
      milestoneId,
      expectedVersion: 0,
    });
    const currentGroup = await value.history.mutateHistory("export-create-current", {
      kind: "create-milestone",
      title: "Current group",
    });
    const currentMilestoneId = (currentGroup.value as { id: string }).id;
    await value.history.mutateHistory("export-default", {
      kind: "set-default-milestone",
      milestoneId: currentMilestoneId,
    });
    await value.history.close();
    const reopened = createAcceptedProjectHistory({
      store: reopenStore(value.store),
    });
    const recovered = await reopened.recover();
    expect(recovered).toMatchObject({
      kind: "recovered",
      accepted: {
        acceptedRecordId: third.accepted.acceptedRecordId,
        styleRoot: {
          acceptedStyleStateId: finalA.publication.acceptedStyleStateId,
        },
      },
    });
    for (const accepted of [opening.accepted, second.accepted, third.accepted])
      expect(await reopened.loadAcceptedRevision(accepted)).toMatchObject({
        kind: "loaded",
        value: accepted,
      });
    await reopened.close();
    const reader = await openAcceptedProjectHistoryReadOnlyInternal(historyRoot(value.store));
    const evidence = await reader.loadEvidence({
      head: opening.accepted.head,
      acceptedRevisionId: opening.accepted.acceptedRevisionId,
      acceptedRecordId: opening.accepted.acceptedRecordId,
    });
    expect(evidence.selector.acceptedRecordId).toBe(opening.accepted.acceptedRecordId);
    expect(evidence.records).toHaveLength(1);
    const userHistory = await reader.loadUserHistoryEvidence({
      head: third.accepted.head,
      acceptedRevisionId: third.accepted.acceptedRevisionId,
      acceptedRecordId: third.accepted.acceptedRecordId,
    });
    const imported = await verifyAcceptedUserHistoryEvidence(userHistory);
    expect(imported.annotations).toEqual(userHistory.annotations);
    expect(imported.annotations?.rows[0]?.current.title).toBe("Edited opening");
    expect(imported.annotations?.rows[0]?.initial.title).toBe("Initialize project");
    expect(imported.annotations?.rows[0]?.current.milestoneId).toBeNull();
    expect(imported.annotations?.control.defaultMilestoneId).toBe(currentMilestoneId);
    expect(
      imported.annotations?.receipts.some((receipt) => receipt.operationId === "export-delete"),
    ).toBe(true);
    await expect(
      verifyAcceptedUserHistoryEvidence({
        ...userHistory,
        annotations: {
          ...userHistory.annotations,
          rows: userHistory.annotations.rows.slice(1),
        },
      }),
    ).rejects.toThrow("snapshot length differs");
    // Only the opening's row has origin opening, in an imported snapshot as at acceptance.
    const rows = userHistory.annotations.rows;
    for (const tampered of [
      [{ ...rows[0]!, origin: "agent" as const }, ...rows.slice(1)],
      [rows[0]!, { ...rows[1]!, origin: "opening" as const }, ...rows.slice(2)],
    ])
      await expect(
        verifyAcceptedUserHistoryEvidence({
          ...userHistory,
          annotations: { ...userHistory.annotations, rows: tampered },
        }),
      ).rejects.toThrow("snapshot identity differs");
    await reader.close();
  }, 60_000);
  it("reports exact source work performed before a later before-image refusal", async () => {
    const source = {
      revision: 1 as const,
      files: ["src/a.ts", "src/z.ts"].map((path) => ({
        path,
        kind: "module" as const,
        bytes: new TextEncoder().encode(
          `export const ${path === "src/a.ts" ? "a" : "z"} = "${path}"`,
        ),
      })),
    };
    const value = await prospective(undefined, source);
    const opening = await value.history.commit(value.requestValue, new AbortController().signal);
    if (opening.kind !== "accepted") throw new Error("expected accepted opening");
    const tree = await buildCanonicalProjectSource(source);
    const first = tree.nodes.find((node) => node.nodeKind === "leaf" && node.path === "src/a.ts");
    if (first?.nodeKind !== "leaf") throw new Error("expected source leaf");
    const request = prospectiveAcceptedOccurrenceRequestV2({
      revision: 2,
      kind: "successor",
      from: {
        head: opening.accepted.head,
        acceptedRevisionId: opening.accepted.acceptedRevisionId,
      },
      sourceDelta: {
        revision: 1,
        fromSourceManifestId: opening.accepted.sourceManifestId,
        mutations: [
          {
            path: "src/a.ts",
            before: {
              kind: first.kind,
              contentId: first.contentId,
              byteLength: first.byteLength,
            },
            after: {
              kind: "module",
              bytes: new TextEncoder().encode("export const value = 2"),
            },
          },
          {
            path: "src/z.ts",
            before: null,
            after: {
              kind: "module",
              bytes: new TextEncoder().encode("export const value = 3"),
            },
          },
        ],
      },
      assetDelta: {
        revision: 1,
        fromAssetManifestId: opening.accepted.projectAssetManifestId,
        mutations: [],
      },
      normalizedProjectRevisionId: value.normalized.normalizedProjectRevisionId,
      headProjectId: value.normalized.normalizedProjectRevisionId,
    });
    const refused = await value.history.projectOccurrence(request, new AbortController().signal);
    expect(refused).toMatchObject({
      kind: "held",
      diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED" }],
      work: {
        sourceBlobsHashed: 1,
        // Each lookup reads root, src directory, and selected leaf. The second
        // before image fails before hashing its bytes or walking proof paths.
        sourceManifestNodesRead: 6,
        sourceBlobsRead: 0,
        nodesRead: 0,
        bytesRead: 0,
        nodesWritten: 0,
        bytesWritten: 0,
      },
    });
    expect(value.history.accepted()).toEqual(opening.accepted);
  });

  it("projects an exact successor while hashing only changed source and asset blobs", async () => {
    const encoder = new TextEncoder();
    const png = (...tail: number[]) =>
      Uint8Array.of(
        0x89,
        0x50,
        0x4e,
        0x47,
        0x0d,
        0x0a,
        0x1a,
        0x0a,
        0,
        0,
        0,
        13,
        0x49,
        0x48,
        0x44,
        0x52,
        ...tail,
      );
    const openingSource = {
      revision: 1 as const,
      files: [
        {
          path: "src/a.ts",
          kind: "module" as const,
          bytes: encoder.encode("export const a = 1"),
        },
        {
          path: "src/b.ts",
          kind: "module" as const,
          bytes: encoder.encode("export const b = 1"),
        },
      ],
    };
    const openingAssets = {
      revision: 1 as const,
      assets: [
        { path: "public/a.png", bytes: png(1) },
        { path: "public/b.png", bytes: png(2) },
      ],
    };
    const artifactPrefix = "b3:";
    const artifacts: Array<{ kind: "artifact"; id: `b3:${string}`; bytes: Uint8Array }> = [
      "bounded-client",
      "bounded-server",
      "bounded-shell",
      "bounded-serve",
    ].map((name) => {
      const bytes = encoder.encode(name);
      return {
        kind: "artifact" as const,
        id: hashCanonicalId(artifactPrefix, bytes),
        bytes,
      };
    });
    const debugArtifacts = [
      '{"version":3,"mappings":"AAAA"}',
      "export const exactSource = true;\n",
      ...Array.from({ length: 64 }, (_, index) => `export const retainedDebug${index} = true;`),
    ].map((source) => {
      const bytes = encoder.encode(source);
      return {
        kind: "artifact" as const,
        id: hashCanonicalId("b3:", bytes) as `b3:${string}`,
        bytes,
      };
    });
    artifacts.push(...debugArtifacts);
    const debugArtifactIds = debugArtifacts.map((artifact) => artifact.id).sort();
    const value = await prospective(sqliteStore({ mode: "serving" }), openingSource, openingAssets);
    const openingSources = await Promise.all(
      openingSource.files.map(async (file) => ({
        canonicalPath: file.path,
        contentHash: await sourceContentHash(file.bytes),
        blobRef: `blob:${file.path}`,
      })),
    );
    const openingCanonicalAssets = openingAssets.assets.map((asset) => {
      const saved = savedProjectAssetV1(asset.path, asset.bytes);
      return {
        path: saved.path,
        contentId: saved.contentId,
        byteLength: saved.byteLength,
        mimeType: saved.mimeType,
        blobRef: `blob:${asset.path}`,
      };
    });
    const openingAcknowledgement = canonicalProjectContentAcknowledgement({
      revision: 2,
      attachmentId: "bounded-opening",
      workspace: {
        attachmentId: "bounded-opening",
        bindingIncarnation: 0,
        generation: 1,
        contentId: savedWorkspaceContentIdV2(
          openingSources.map(({ canonicalPath, contentHash }) => ({
            canonicalPath,
            contentHash,
          })),
          openingCanonicalAssets.map(({ path, contentId, byteLength, mimeType }) => ({
            path,
            contentId,
            byteLength,
            mimeType,
          })),
        ),
      },
      head: value.projected.occurrence.head,
      sources: openingSources,
      assets: openingCanonicalAssets,
      observationProof: { adapter: "test", cursor: "opening" },
    });
    const openingDeliveryIntent = projectDeliveryIntentV4({
      revision: 4,
      head: value.projected.occurrence.head,
      sourceManifestId: value.projected.occurrence.sourceManifestId,
      projectAssetManifestId: value.projected.occurrence.projectAssetManifestId,
      content: {
        kind: "already-synchronized",
        acknowledgement: openingAcknowledgement,
      },
      normalizedProjectRevisionId: value.projected.occurrence.normalizedProjectRevisionId,
      sourceTarget: sourceTargetFor(value.requestValue),
      clientArtifactId: artifacts[0]!.id,
      serverArtifactId: artifacts[1]!.id,
      browserShellRuntimeId: artifacts[2]!.id,
      servingContractId: artifacts[3]!.id,
      debugArtifactIds,
      publicationPieceIds: [artifacts[0]!.id],
    });
    await expect(
      value.history.commit(
        {
          ...value.requestValue,
          sidecars: [...value.requestValue.sidecars, ...artifacts.slice(0, -1)],
          deliveryIntent: openingDeliveryIntent,
        },
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED" }],
    });
    const committed = await value.history.commit(
      {
        ...value.requestValue,
        sidecars: [...value.requestValue.sidecars, ...artifacts],
        deliveryIntent: openingDeliveryIntent,
      },
      new AbortController().signal,
    );
    if (committed.kind !== "accepted")
      throw new Error(`expected accepted opening: ${JSON.stringify(committed)}`);
    expect(value.history.deliveryStatus()).toMatchObject({ kind: "pending" });
    if (committed.accepted.deliveryIntentId === undefined)
      throw new Error("expected opening delivery intent");
    expect(value.history.newestDeliveredSelector()).toBeNull();
    // An acknowledgement of another intent id is refused and names nothing.
    expect(
      await value.history.completeDelivery({
        acceptedRevisionId: committed.accepted.acceptedRevisionId,
        acceptedRecordId: committed.accepted.acceptedRecordId,
        deliveryIntentId: `pdi4_b3:${"0".repeat(32)}`,
      }),
    ).toBe(false);
    expect(value.history.newestDeliveredSelector()).toBeNull();
    expect(
      await value.history.completeDelivery({
        acceptedRevisionId: committed.accepted.acceptedRevisionId,
        acceptedRecordId: committed.accepted.acceptedRecordId,
        deliveryIntentId: committed.accepted.deliveryIntentId,
      }),
    ).toBe(true);
    const openingDelivered = {
      head: committed.accepted.head,
      acceptedRevisionId: committed.accepted.acceptedRevisionId,
      acceptedRecordId: committed.accepted.acceptedRecordId,
    };
    expect(value.history.newestDeliveredSelector()).toEqual(openingDelivered);
    const initialTree = await buildCanonicalProjectSource(openingSource);
    const beforeSource = initialTree.nodes.find(
      (node) => node.nodeKind === "leaf" && node.path === "src/a.ts",
    );
    if (beforeSource === undefined || beforeSource.nodeKind !== "leaf")
      throw new Error("expected source leaf");
    const canonicalAssets = canonicalCompleteProjectAssetsV1(
      openingAssets,
      openingSource.files.map((file) => file.path),
    );
    const beforeAsset = savedProjectAssetV1("public/a.png", canonicalAssets.assets[0]!.bytes);
    const nextSource = {
      revision: 1 as const,
      files: [
        {
          path: "src/a.ts",
          kind: "module" as const,
          bytes: encoder.encode("export const a = 2"),
        },
        openingSource.files[1]!,
      ],
    };
    const nextAssets = [
      savedProjectAssetV1("public/a.png", png(3)),
      savedProjectAssetV1("public/b.png", png(2)),
    ];
    const nextState = {
      ...value,
      ...normalizedFixture(nextSource, {
        revision: 1,
        assets: nextAssets.map((asset) => ({
          path: asset.path,
          bytes: asset.bytes,
        })),
      }),
    };
    const successorRequest = prospectiveAcceptedOccurrenceRequestV2({
      revision: 2,
      kind: "successor",
      from: {
        head: committed.accepted.head,
        acceptedRevisionId: committed.accepted.acceptedRevisionId,
      },
      sourceDelta: {
        revision: 1,
        fromSourceManifestId: committed.accepted.sourceManifestId,
        mutations: [
          {
            path: "src/a.ts",
            before: {
              kind: beforeSource.kind,
              contentId: beforeSource.contentId,
              byteLength: beforeSource.byteLength,
            },
            after: { kind: "module", bytes: nextSource.files[0]!.bytes },
          },
        ],
      },
      assetDelta: {
        revision: 1,
        fromAssetManifestId: committed.accepted.projectAssetManifestId,
        mutations: [
          {
            path: "public/a.png",
            before: {
              contentId: beforeAsset.contentId,
              byteLength: beforeAsset.byteLength,
              mimeType: beforeAsset.mimeType,
            },
            after: { bytes: nextAssets[0]!.bytes },
          },
        ],
      },
      normalizedProjectRevisionId: nextState.normalized.normalizedProjectRevisionId,
      headProjectId: nextState.normalized.normalizedProjectRevisionId,
    });
    const nativeMap = Array.prototype.map;
    const internalSourceStates = (
      value.history as unknown as {
        sourceTrees: Map<
          string,
          {
            addresses: {
              source: Map<string, string>;
              nodes: Map<string, string>;
            };
          }
        >;
      }
    ).sourceTrees;
    const addresses = internalSourceStates.get(committed.accepted.sourceManifestId)!.addresses;
    for (const index of [addresses.source, addresses.nodes]) {
      Object.defineProperty(index, Symbol.iterator, {
        value: () => {
          throw new Error("successor copied the complete source address index");
        },
      });
    }
    Array.prototype.map = function <T, U>(
      this: T[],
      callback: (value: T, index: number, array: T[]) => U,
      thisArg?: unknown,
    ): U[] {
      if (
        this.length === 2 &&
        this.every(
          (row) =>
            typeof row === "object" &&
            row !== null &&
            "path" in row &&
            String(row.path).startsWith("src/"),
        )
      )
        throw new Error("successor enumerated the complete source roster");
      return nativeMap.call(this, callback, thisArg) as U[];
    };
    let projected: Awaited<ReturnType<typeof value.history.projectOccurrence>>;
    try {
      projected = await value.history.projectOccurrence(
        successorRequest,
        new AbortController().signal,
      );
    } finally {
      Array.prototype.map = nativeMap;
    }
    expect(projected.kind).toBe("projected");
    if (projected.kind !== "projected") throw new Error("expected successor projection");
    const completeSourceTree = await buildCanonicalProjectSource(nextSource);
    const completeAssetTree = buildProjectAssetTreeV1(nextAssets);
    const completeAssetManifest = projectAssetManifestV1({
      revision: 1,
      assetCount: nextAssets.length,
      totalByteLength: nextAssets.reduce((total, asset) => total + asset.byteLength, 0),
      root: completeAssetTree.root === null ? null : projectAssetRootIdV1(completeAssetTree.root),
    });
    expect(projected.occurrence).toMatchObject({
      kind: "successor",
      sourceManifestId: completeSourceTree.manifest.manifestId,
      projectAssetManifestId: completeAssetManifest.manifestId,
    });
    expect(projected.work).toMatchObject({
      sourceBlobsHashed: 2,
      sourceBlobsWritten: 0,
      assetBlobsWritten: 0,
    });
    const acknowledgedSources = await Promise.all(
      nextSource.files.map(async (file) => ({
        canonicalPath: file.path,
        contentHash: await sourceContentHash(file.bytes),
        blobRef: `blob:${file.path}`,
      })),
    );
    const acknowledgedAssets = nextAssets.map((asset) => ({
      path: asset.path,
      contentId: asset.contentId,
      byteLength: asset.byteLength,
      mimeType: asset.mimeType,
      blobRef: `blob:${asset.path}`,
    }));
    const acknowledgement = canonicalProjectContentAcknowledgement({
      revision: 2,
      attachmentId: "bounded-successor",
      workspace: {
        attachmentId: "bounded-successor",
        bindingIncarnation: 0,
        generation: 1,
        contentId: savedWorkspaceContentIdV2(
          acknowledgedSources.map(({ canonicalPath, contentHash }) => ({
            canonicalPath,
            contentHash,
          })),
          acknowledgedAssets.map(({ path, contentId, byteLength, mimeType }) => ({
            path,
            contentId,
            byteLength,
            mimeType,
          })),
        ),
      },
      head: projected.occurrence.head,
      sources: acknowledgedSources,
      assets: acknowledgedAssets,
      observationProof: { adapter: "test", cursor: "successor" },
    });
    const candidate = acceptedMaterial(
      nextState,
      successorRequest,
      projected,
      `pci1_b3:${hex(203)}`,
    );
    const deliveryIntent = projectDeliveryIntentV4({
      revision: 4,
      head: projected.occurrence.head,
      sourceManifestId: projected.occurrence.sourceManifestId,
      projectAssetManifestId: projected.occurrence.projectAssetManifestId,
      content: { kind: "already-synchronized", acknowledgement },
      normalizedProjectRevisionId: projected.occurrence.normalizedProjectRevisionId,
      sourceTarget: sourceTargetFor(candidate, committed.accepted),
      clientArtifactId: artifacts[0]!.id,
      serverArtifactId: artifacts[1]!.id,
      browserShellRuntimeId: artifacts[2]!.id,
      servingContractId: artifacts[3]!.id,
      debugArtifactIds,
      publicationPieceIds: [artifacts[0]!.id],
    });
    expect(
      await value.history.commit({ ...candidate, deliveryIntent }, new AbortController().signal),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED" }],
    });
    expect(
      await value.history.commit(
        {
          ...candidate,
          sidecars: [
            ...candidate.sidecars,
            ...artifacts.map((artifact, index) =>
              index === 0 ? { ...artifact, bytes: Uint8Array.of(99) } : artifact,
            ),
          ],
          deliveryIntent,
        },
        new AbortController().signal,
      ),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED" }],
    });
    const { value: accepted, counts: retainedWork } = await counted(() =>
      value.history.commit(
        {
          ...candidate,
          // Equal caller copies are admitted to the existing private arrays before reuse.
          sidecars: [
            ...candidate.sidecars,
            ...artifacts.map((artifact) => ({
              ...artifact,
              bytes: Uint8Array.from(artifact.bytes),
            })),
          ],
          deliveryIntent,
        },
        new AbortController().signal,
      ),
    );
    expect(retainedWork.get("history.commit.retained-publication-objects")).toBeGreaterThanOrEqual(
      artifacts.length,
    );
    // Unchanged small pieces do not add a publication row or SQLite byte comparison per piece.
    expect(retainedWork.get("history.commit.publication-rows")).toBeLessThan(artifacts.length);
    expect(retainedWork.get("history.sqlite.durable-byte-compares") ?? 0).toBeLessThan(
      artifacts.length,
    );
    expect(retainedWork.get("history.loaded-material.sidecar-bytes-copied") ?? 0).toBe(0);
    expect(accepted).toMatchObject({ kind: "accepted" });
    if (accepted.kind !== "accepted") throw new Error("expected successor");
    expect(value.history.deliveryStatus()).toMatchObject({
      kind: "pending",
      accepted: { acceptedRecordId: accepted.accepted.acceptedRecordId },
    });
    // The pending successor is not delivered: the newest delivered record is still the opening.
    expect(value.history.newestDeliveredSelector()).toEqual(openingDelivered);

    hashProbe.prefixes.length = 0;
    const loaded = await value.history.loadAcceptedRevision({
      acceptedRevisionId: accepted.accepted.acceptedRevisionId,
      acceptedRecordId: accepted.accepted.acceptedRecordId,
    });
    expect(loaded).toMatchObject({ kind: "loaded" });
    // Durability retains the exact acceptance-owned material; delivery does not
    // rebuild or rehash the same closure after a fast commit.
    expect(hashProbe.prefixes.filter((prefix) => prefix === artifactPrefix)).toHaveLength(0);
    if (loaded.kind !== "loaded") throw new Error("expected loaded successor");
    expect(loaded.material.source).toEqual({ ...nextSource, dependencies: [] });
    expect(loaded.material.deliveryIntent?.debugArtifactIds).toEqual(debugArtifactIds);
    for (const debug of debugArtifacts)
      expect(loaded.material.sidecars.find((artifact) => artifact.id === debug.id)?.bytes).toEqual(
        debug.bytes,
      );
    expect(loaded.material.assets).toEqual({
      revision: 1,
      assets: nextAssets.map(({ path, bytes }) => ({ path, bytes })),
    });
    // Restore admits loaded assets as complete project assets. Each record is a byte record over
    // the accepted row's bytes, and reads are detached copies.
    expect(canonicalCompleteProjectAssetsV1(loaded.material.assets)).toEqual(
      loaded.material.assets,
    );
    for (const [index, asset] of loaded.material.assets.assets.entries()) {
      expect(immutableByteRecordHolds(asset, nextAssets[index]!.bytes)).toBe(true);
      const read = asset.bytes;
      read[0] = read[0]! ^ 0xff;
      expect(asset.bytes).toEqual(nextAssets[index]!.bytes);
    }
    // An artifact the edit left alone is one record in both revisions' material, so its bytes
    // are held once.
    const openingLoaded = await value.history.loadAcceptedRevision({
      acceptedRevisionId: committed.accepted.acceptedRevisionId,
      acceptedRecordId: committed.accepted.acceptedRecordId,
    });
    if (openingLoaded.kind !== "loaded") throw new Error("expected loaded opening");
    const openingArtifacts = openingLoaded.material.sidecars.filter(
      (sidecar) => sidecar.kind === "artifact",
    );
    expect(openingArtifacts.length).toBeGreaterThan(0);
    for (const artifact of openingArtifacts) {
      expect(loaded.material.sidecars.find((sidecar) => sidecar.id === artifact.id)).toBe(artifact);
      const expected = artifact.bytes;
      artifact.bytes.fill(0);
      expect(artifact.bytes).toEqual(expected);
    }
    const exposed = loaded.material.source.files[0]!.bytes;
    exposed.fill(0);
    const reread = await value.history.readSourcePaths(accepted.accepted, ["src/a.ts"]);
    if (reread.kind !== "loaded") throw new Error("expected source reload");
    expect(reread.files[0]!.bytes).toEqual(nextSource.files[0]!.bytes);

    await value.history.close();
    const reopened = createAcceptedProjectHistory({
      store: reopenStore(value.store),
    });
    expect(await reopened.recover()).toMatchObject({
      kind: "recovered",
      accepted: { acceptedRecordId: accepted.accepted.acceptedRecordId },
    });
    const restored = await reopened.loadAcceptedRevision(accepted.accepted);
    if (restored.kind !== "loaded") throw new Error("expected restored debug closure");
    expect(restored.material.deliveryIntent?.debugArtifactIds).toEqual(debugArtifactIds);
    for (const debug of debugArtifacts)
      expect(
        restored.material.sidecars.find((artifact) => artifact.id === debug.id)?.bytes,
      ).toEqual(debug.bytes);
    expect(reopened.deliveryStatus()).toMatchObject({
      kind: "pending",
      accepted: { acceptedRecordId: accepted.accepted.acceptedRecordId },
    });
    expect(reopened.newestDeliveredSelector()).toEqual(openingDelivered);
    // The successor's acknowledgement makes it the highest-sequence delivered entry.
    expect(
      await reopened.completeDelivery({
        acceptedRevisionId: accepted.accepted.acceptedRevisionId,
        acceptedRecordId: accepted.accepted.acceptedRecordId,
        deliveryIntentId: accepted.accepted.deliveryIntentId!,
      }),
    ).toBe(true);
    const successorDelivered = {
      head: accepted.accepted.head,
      acceptedRevisionId: accepted.accepted.acceptedRevisionId,
      acceptedRecordId: accepted.accepted.acceptedRecordId,
    };
    expect(reopened.newestDeliveredSelector()).toEqual(successorDelivered);
    await reopened.close();
    const reader = await openAcceptedProjectHistoryReadOnlyInternal(historyRoot(value.store));
    try {
      expect(reader.newestDeliveredSelector()).toEqual(successorDelivered);
    } finally {
      await reader.close();
    }
  }, 15_000);
  describe("NF record closure", () => {
    const encoder = new TextEncoder();
    /** Opaque unit bytes: history stores them and pairs them under the unit domain only. */
    const unitBytes = (path: string) => encoder.encode(JSON.stringify({ abi: "nf-unit/7", path }));
    const recordOf = (units: readonly { path: string; bytes: Uint8Array }[]) => {
      const record: NfRecordV1 = {
        abi: "nf-record/6",
        projection: "client",
        partitionId: "application-client",
        linkingAbi: "nf-application/2",
        linkerAbi: "nf-linker/2",
        profile: {
          id: "unified-interpreter/v1",
          projection: "client",
          sourceOwner: "project",
          defaults: {
            defaultExecutor: { client: "interpreter", server: "interpreter" },
            interpreterProfile: "relaxed",
          },
          programProfile: null,
          relaxed: {
            id: "relaxed/v10",
            projection: "client",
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
          },
          strict: {
            id: "bounded-nf/server-v1",
            interpreterAbi: "interpreter/1",
            workerEnvironmentAbi: "worker-environment/1",
            externalCallAbi: "linked-call/1",
            projection: "server",
            interpreterAmbientAuthority: "none",
            externalTargetTrust: "permissive-server-module",
            capabilityPolicyId: "policy/default",
            activationResources: {
              fuel: 10_000,
              allocation: 10_000,
              deadlineMs: 1_000,
              nfMetering: "deterministic",
              externalMetering: "worker-ops-ceilings-only",
            },
            invocationResources: {
              fuel: 100_000,
              allocation: 100_000,
              deadlineMs: 5_000,
              nfMetering: "disabled",
              externalMetering: "worker-ops-ceilings-only",
            },
          },
        },
        units: units.map(({ path, bytes }) => ({ path, unitId: nfUnitIdOf(bytes) })),
        entries: [],
        externalTargets: [],
        partitionDependencyEdges: [],
        // One module's host bindings: the record root names them as one part.
        hostBindings: [
          {
            slot: "src/App.tsx#createSignal",
            installedLibraryId: "lib:solid-js",
            specifier: "solid-js",
            exportName: "createSignal",
            profile: "relaxed",
            operation: "call",
            adapter: "relaxed-live/v1",
          },
        ],
        callGrants: [],
        initialization: units.map(({ path }) => path),
        siteRosterId: null,
      };
      const { bytes, parts } = encodeNfRecordWithPartsV1(record);
      return { id: nfRecordIdOf(bytes), bytes, parts };
    };
    const units = [unitBytes("src/App.tsx"), unitBytes("src/Row.tsx")];
    const record = recordOf([
      { path: "src/App.tsx", bytes: units[0]! },
      { path: "src/Row.tsx", bytes: units[1]! },
    ]);
    const unitArtifacts = units.map((bytes) => ({
      kind: "artifact" as const,
      id: nfUnitIdOf(bytes) as `b3:${string}`,
      bytes,
    }));
    const recordArtifact = {
      kind: "artifact" as const,
      id: record.id as `b3:${string}`,
      bytes: record.bytes,
    };
    const unitIds = unitArtifacts.map((artifact) => artifact.id).sort();
    const partArtifacts = [...record.parts].map(([id, bytes]) => ({
      kind: "artifact" as const,
      id,
      bytes,
    }));
    const partIds = partArtifacts.map((artifact) => artifact.id);
    const openAt = (root: string) => {
      const store = SqliteAcceptedHistoryStore.open(root);
      historyStores.add(store);
      historyStoreRoots.set(store, root);
      return store;
    };

    function deliveryOf(
      material: ReturnType<typeof acceptedMaterial>,
      name: string,
      previous?: AcceptedProjectRevisionV3,
    ) {
      const artifacts = ["client", "server", "shell", "serving-contract"].map((part) => {
        const bytes = encoder.encode(`${name}-${part}`);
        return { kind: "artifact" as const, id: hashCanonicalId("b3:", bytes), bytes };
      });
      const acknowledgement = canonicalProjectContentAcknowledgement({
        revision: 2,
        attachmentId: name,
        workspace: {
          attachmentId: name,
          bindingIncarnation: 0,
          generation: 1,
          contentId: savedWorkspaceContentIdV2([], []),
        },
        head: material.occurrence.head,
        sources: [],
        assets: [],
        observationProof: { adapter: "test", cursor: name },
      });
      const intent = (interpreted: {
        clientRecordId: `b3:${string}` | null;
        serverRecordId: null;
        unitIds: readonly `b3:${string}`[];
        partIds?: readonly `b3:${string}`[];
      }) =>
        projectDeliveryIntentV4({
          revision: 4,
          head: material.occurrence.head,
          sourceManifestId: material.occurrence.sourceManifestId,
          projectAssetManifestId: material.occurrence.projectAssetManifestId,
          content: { kind: "already-synchronized", acknowledgement },
          normalizedProjectRevisionId: material.occurrence.normalizedProjectRevisionId,
          sourceTarget: sourceTargetFor(material, previous),
          clientArtifactId: artifacts[0]!.id,
          publicationPieceIds: [artifacts[0]!.id],
          serverArtifactId: artifacts[1]!.id,
          browserShellRuntimeId: artifacts[2]!.id,
          servingContractId: artifacts[3]!.id,
          interpreted: { partIds, ...interpreted },
        });
      return { artifacts, intent };
    }

    it("refuses an incomplete unit closure, then loads every recorded unit by its id", async () => {
      const value = await prospective(sqliteStore({ mode: "serving" }));
      const { artifacts, intent } = deliveryOf(value.requestValue, "interpreted-opening");
      const complete = intent({ clientRecordId: recordArtifact.id, serverRecordId: null, unitIds });
      // History pairs each interpreted sidecar under the one scheme its id names.
      expect(() => intent({ clientRecordId: unitIds[0]!, serverRecordId: null, unitIds })).toThrow(
        /names both a unit and a record/,
      );
      // A listed unit whose bytes are absent.
      expect(
        await value.history.commit(
          {
            ...value.requestValue,
            sidecars: [
              ...value.requestValue.sidecars,
              ...artifacts,
              recordArtifact,
              ...partArtifacts,
              unitArtifacts[0]!,
            ],
            deliveryIntent: complete,
          },
          new AbortController().signal,
        ),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED" }],
      });
      // A record naming a unit the closure does not list.
      expect(
        await value.history.commit(
          {
            ...value.requestValue,
            sidecars: [
              ...value.requestValue.sidecars,
              ...artifacts,
              recordArtifact,
              ...partArtifacts,
              unitArtifacts[0]!,
            ],
            deliveryIntent: intent({
              clientRecordId: recordArtifact.id,
              serverRecordId: null,
              unitIds: [unitArtifacts[0]!.id],
            }),
          },
          new AbortController().signal,
        ),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED" }],
      });
      // Unit bytes under their plain content hash do not bind the unit id.
      expect(
        await value.history.commit(
          {
            ...value.requestValue,
            sidecars: [
              ...value.requestValue.sidecars,
              ...artifacts,
              recordArtifact,
              ...partArtifacts,
              unitArtifacts[0]!,
              { ...unitArtifacts[1]!, bytes: unitBytes("src/Other.tsx") },
            ],
            deliveryIntent: complete,
          },
          new AbortController().signal,
        ),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED" }],
      });
      // Bytes this process hashed to another unit's id are hashed under this one, not taken as issued.
      expect(
        await value.history.commit(
          {
            ...value.requestValue,
            sidecars: [
              ...value.requestValue.sidecars,
              ...artifacts,
              recordArtifact,
              ...partArtifacts,
              unitArtifacts[0]!,
              { ...unitArtifacts[1]!, bytes: units[0]! },
            ],
            deliveryIntent: complete,
          },
          new AbortController().signal,
        ),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED" }],
      });
      // A record whose host-binding part the closure does not list, or lists without its bytes.
      for (const [deliveryIntent, sidecars] of [
        [
          intent({ clientRecordId: recordArtifact.id, serverRecordId: null, unitIds, partIds: [] }),
          [recordArtifact, ...partArtifacts, ...unitArtifacts],
        ],
        [complete, [recordArtifact, ...unitArtifacts]],
      ] as const) {
        expect(
          await value.history.commit(
            {
              ...value.requestValue,
              sidecars: [...value.requestValue.sidecars, ...artifacts, ...sidecars],
              deliveryIntent,
            },
            new AbortController().signal,
          ),
        ).toMatchObject({
          kind: "refused",
          diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED" }],
        });
      }
      expect(value.history.accepted()).toBeNull();
      expect(value.store.readCurrentSnapshot()).toBeNull();

      // The arrays the issuer hashed bind their ids at commit without hashing again.
      const hashed = new Map<string, number>();
      const global = globalThis as { __karstWorkSinkV1?: unknown };
      global.__karstWorkSinkV1 = {
        count: (name: string, amount = 1) => {
          if (name.startsWith("program.nf-")) hashed.set(name, (hashed.get(name) ?? 0) + amount);
        },
        span: () => undefined,
        mark: () => undefined,
      };
      let committed;
      try {
        committed = await value.history.commit(
          {
            ...value.requestValue,
            sidecars: [
              ...value.requestValue.sidecars,
              ...artifacts,
              recordArtifact,
              ...partArtifacts,
              ...unitArtifacts,
            ],
            deliveryIntent: complete,
          },
          new AbortController().signal,
        );
      } finally {
        delete global.__karstWorkSinkV1;
      }
      expect([...hashed]).toEqual([]);
      if (committed.kind !== "accepted")
        throw new Error(`expected accepted opening: ${JSON.stringify(committed)}`);
      const root = historyRoot(value.store);
      await value.history.close();
      historyStores.delete(value.store);

      const reopened = createAcceptedProjectHistory({ store: openAt(root) });
      expect(await reopened.recover()).toMatchObject({ kind: "recovered" });
      const loaded = await reopened.loadAcceptedRevision(committed.accepted);
      if (loaded.kind !== "loaded") throw new Error("expected the interpreted closure to load");
      expect(loaded.material.deliveryIntent?.interpreted).toEqual({
        clientRecordId: record.id,
        serverRecordId: null,
        unitIds,
        partIds,
      });
      for (const artifact of [recordArtifact, ...partArtifacts, ...unitArtifacts]) {
        expect(
          loaded.material.sidecars.find((sidecar) => sidecar.id === artifact.id)?.bytes,
        ).toEqual(artifact.bytes);
      }
      await reopened.close();
    });

    it("checks a record its issuer encoded in this process from the issuer's lists", async () => {
      // The same record encoded again: another array under the same id, bound like the issuer's.
      const issued = recordOf([
        { path: "src/App.tsx", bytes: units[0]! },
        { path: "src/Row.tsx", bytes: units[1]! },
      ]);
      expect(issued.id).toBe(record.id);
      expect(issued.bytes).not.toBe(record.bytes);
      bindNfRecordClosure(issued.bytes, {
        projection: "client",
        unitIds: unitArtifacts.map((artifact) => artifact.id as never),
        partIds,
      });
      const issuedArtifact = { ...recordArtifact, bytes: issued.bytes };
      const value = await prospective(sqliteStore({ mode: "serving" }));
      const { artifacts, intent } = deliveryOf(value.requestValue, "interpreted-issued");
      const complete = intent({ clientRecordId: recordArtifact.id, serverRecordId: null, unitIds });
      const commit = async (
        deliveryIntent: ReturnType<typeof intent>,
        sidecars: readonly { kind: "artifact"; id: `b3:${string}`; bytes: Uint8Array }[],
      ) => {
        let decodes = 0;
        const global = globalThis as { __karstWorkSinkV1?: unknown };
        global.__karstWorkSinkV1 = {
          count: (name: string, amount = 1) => {
            if (name === "history.commit.interpreted-record-decodes") decodes += amount;
          },
          span: () => undefined,
          mark: () => undefined,
        };
        try {
          const committed = await value.history.commit(
            {
              ...value.requestValue,
              sidecars: [...value.requestValue.sidecars, ...artifacts, ...sidecars],
              deliveryIntent,
            },
            new AbortController().signal,
          );
          return { committed, decodes };
        } finally {
          delete global.__karstWorkSinkV1;
        }
      };
      const refused = {
        kind: "refused",
        diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED" }],
      };
      // The issuer's units are not the listed units.
      expect(
        await commit(
          intent({
            clientRecordId: recordArtifact.id,
            serverRecordId: null,
            unitIds: [unitIds[0]!],
          }),
          [issuedArtifact, ...partArtifacts, unitArtifacts.find((row) => row.id === unitIds[0])!],
        ),
      ).toMatchObject({ committed: refused, decodes: 0 });
      // A part the issuer named is not listed, or listed without its bytes.
      expect(
        await commit(
          intent({ clientRecordId: recordArtifact.id, serverRecordId: null, unitIds, partIds: [] }),
          [issuedArtifact, ...partArtifacts, ...unitArtifacts],
        ),
      ).toMatchObject({ committed: refused, decodes: 0 });
      expect(await commit(complete, [issuedArtifact, ...unitArtifacts])).toMatchObject({
        committed: refused,
      });
      // Complete: accepted without decoding the record.
      expect(
        await commit(complete, [issuedArtifact, ...partArtifacts, ...unitArtifacts]),
      ).toMatchObject({ committed: { kind: "accepted" }, decodes: 0 });
      await value.history.close();
      historyStores.delete(value.store);
    });

    it("stores delivery id lists as shared chunks and normalized material once, and restores both", async () => {
      const files = {
        revision: 1 as const,
        files: [
          {
            path: "src/a.ts",
            kind: "module" as const,
            bytes: encoder.encode("export const a = 1"),
          },
          {
            path: "src/b.ts",
            kind: "module" as const,
            bytes: encoder.encode("export const b = 2"),
          },
        ],
      };
      const value = await prospective(sqliteStore({ mode: "serving" }), files);
      const signal = new AbortController().signal;
      const material = value.requestValue.normalized.material;
      // One material object is also a server piece; the other is material only.
      expect(material.length).toBeGreaterThan(1);
      // The first server piece has a normalized module's exact bytes, as a carrier module's
      // `nfProto` piece has its NF projection.
      const shared = material[0]!.bytes;
      const piece = (bytes: Uint8Array) => ({
        kind: "artifact" as const,
        id: hashCanonicalId("b3:", bytes) as `b3:${string}`,
        bytes,
      });
      const firstPieces = [
        piece(shared),
        ...Array.from({ length: 159 }, (_, index) => piece(encoder.encode(`piece-${index}`))),
      ];
      const commitWith = async (
        input: ReturnType<typeof acceptedMaterial>,
        pieces: readonly ReturnType<typeof piece>[],
        previous?: AcceptedProjectRevisionV3,
      ) => {
        const { artifacts, intent } = deliveryOf(input, "chunked", previous);
        const deliveryIntent = projectDeliveryIntentV4({
          ...intent({ clientRecordId: recordArtifact.id, serverRecordId: null, unitIds }),
          // Content the acknowledgement does not cover is installed, not acknowledged.
          content: { kind: "install-required", expectedWorkspaceRevision: null },
          serverPieceIds: pieces.map((row) => row.id).sort(),
        });
        const committed = await value.history.commit(
          {
            ...input,
            sidecars: [
              ...input.sidecars,
              ...artifacts,
              recordArtifact,
              ...partArtifacts,
              ...unitArtifacts,
              ...pieces,
            ],
            deliveryIntent,
          },
          signal,
        );
        if (committed.kind !== "accepted")
          throw new Error(`expected acceptance: ${JSON.stringify(committed)}`);
        expect(
          await value.history.completeDelivery({
            acceptedRevisionId: committed.accepted.acceptedRevisionId,
            acceptedRecordId: committed.accepted.acceptedRecordId,
            deliveryIntentId: committed.accepted.deliveryIntentId!,
          }),
        ).toBe(true);
        return { accepted: committed, deliveryIntent };
      };
      const root = historyRoot(value.store);
      const chunkObjects = () => {
        const database = new DatabaseSync(join(root, "history.sqlite"), { readOnly: true });
        try {
          return (
            database
              .prepare(
                `SELECT object_id, bytes FROM canonical_objects
                 WHERE namespace = 'accepted-history-object' AND codec = 'accepted-history-object/1'`,
              )
              .all() as { object_id: string; bytes: Uint8Array }[]
          )
            .map((row) => decodeAcceptedHistoryObject(row.object_id, new Uint8Array(row.bytes)))
            .filter((object) => object.kind === "delivery-intent-chunk");
        } finally {
          database.close();
        }
      };
      const first = await commitWith(value.requestValue, firstPieces);
      const firstChunks = new Set(chunkObjects().map((object) => object.objectId));
      expect(firstChunks.size).toBeGreaterThan(8);

      // A successor whose server pieces differ in one id writes only the chunks around it.
      const secondPieces = [...firstPieces];
      secondPieces[100] = piece(encoder.encode("piece-edited"));
      const second = await commitWith(
        await noChangeSuccessor(value, first.accepted, 231),
        secondPieces,
        first.accepted.accepted,
      );
      const secondOnly = chunkObjects().filter((object) => !firstChunks.has(object.objectId));
      expect(secondOnly.length).toBeGreaterThanOrEqual(1);
      expect(secondOnly.length).toBeLessThanOrEqual(3);

      // The shared bytes are one stored row: no inline normalized object repeats them.
      const database = new DatabaseSync(join(root, "history.sqlite"), { readOnly: true });
      const rows = database
        .prepare(`SELECT namespace, codec, bytes FROM canonical_objects`)
        .all() as {
        namespace: string;
        codec: string;
        bytes: Uint8Array;
      }[];
      database.close();
      const sameBytes = (left: Uint8Array, right: Uint8Array) =>
        left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);
      expect(
        rows
          .filter((row) => sameBytes(new Uint8Array(row.bytes), shared))
          .map((row) => row.namespace),
      ).toEqual(["artifact-piece"]);

      // Restart: both revisions restore their exact intent and material, also when loading
      // verifies the closure (a shared material object is not a divergent artifact object).
      await value.history.close();
      historyStores.delete(value.store);
      for (const verifyLoadedMaterial of [false, true]) {
        const reopened = createAcceptedProjectHistory({
          store: openAt(root),
          verifyLoadedMaterial,
        });
        expect(await reopened.recover()).toMatchObject({ kind: "recovered" });
        for (const { accepted, deliveryIntent } of [first, second]) {
          const loaded = await reopened.loadAcceptedRevision(accepted.accepted);
          if (loaded.kind !== "loaded") throw new Error("expected the revision to load");
          expect(loaded.material.deliveryIntent).toEqual(deliveryIntent);
          const rows = (items: readonly (typeof material)[number][]) =>
            items
              .map((item) => [item.kind, item.id, item.bytes] as const)
              .sort(([, left], [, right]) => (left < right ? -1 : 1));
          expect(rows(loaded.material.normalized.material)).toEqual(rows(material));
          expect(
            loaded.material.sidecars.find((row) => row.id === firstPieces[0]!.id)?.bytes,
          ).toEqual(shared);
        }
        await reopened.close();
      }

      // A missing chunk of the head's intent holds KST_HISTORY_INTEGRITY_FAILED naming the chunk.
      const dropped = secondOnly[0]!;
      const writable = new DatabaseSync(join(root, "history.sqlite"));
      writable
        .prepare(
          `DELETE FROM canonical_objects
           WHERE namespace = 'accepted-history-object' AND object_id = ?`,
        )
        .run(dropped.objectId);
      writable.close();
      const damaged = createAcceptedProjectHistory({ store: openAt(root) });
      expect(await damaged.recover()).toMatchObject({ kind: "recovered" });
      expect(await damaged.loadAcceptedRevision(second.accepted.accepted)).toMatchObject({
        kind: "held",
        diagnostics: [
          {
            code: "KST_HISTORY_INTEGRITY_FAILED",
            repair: {
              params: {
                reason: "missing-closure",
                artifactId: hashCanonicalId("b3:", dropped.bytes),
              },
            },
          },
        ],
      });
      await damaged.close();
    });

    it("finds the head's artifact rows by piece id in the first commit after restart", async () => {
      const signal = new AbortController().signal;
      const piece = (text: string) => {
        const bytes = encoder.encode(text);
        return { kind: "artifact" as const, id: hashCanonicalId("b3:", bytes), bytes };
      };
      const pieces = Array.from({ length: 8 }, (_, index) => piece(`reused-piece-${index}`));
      /** `input` with the delivery artifacts, the NF record closure and `sidecars` as pieces. */
      const requestOf = (
        input: ReturnType<typeof acceptedMaterial>,
        sidecars: readonly ReturnType<typeof piece>[],
        previous?: AcceptedProjectRevisionV3,
      ) => {
        const { artifacts, intent } = deliveryOf(input, "piece-reuse", previous);
        return {
          ...input,
          sidecars: [
            ...input.sidecars,
            ...artifacts,
            recordArtifact,
            ...partArtifacts,
            ...unitArtifacts,
            ...sidecars,
          ],
          deliveryIntent: projectDeliveryIntentV4({
            ...intent({ clientRecordId: recordArtifact.id, serverRecordId: null, unitIds }),
            content: { kind: "install-required", expectedWorkspaceRevision: null },
            serverPieceIds: sidecars.map((row) => row.id).sort(),
          }),
        };
      };
      const commitDelivered = async (
        history: ReturnType<typeof createAcceptedProjectHistory>,
        request: ReturnType<typeof requestOf>,
      ) => {
        const { value: committed, counts } = await counted(() => history.commit(request, signal));
        if (committed.kind !== "accepted")
          throw new Error(`expected acceptance: ${JSON.stringify(committed)}`);
        await history.completeDelivery({
          acceptedRevisionId: committed.accepted.acceptedRevisionId,
          acceptedRecordId: committed.accepted.acceptedRecordId,
          deliveryIntentId: committed.accepted.deliveryIntentId!,
        });
        return { committed, counts };
      };
      const storedRows = (store: SqliteAcceptedHistoryStore) => {
        const database = new DatabaseSync(join(historyRoot(store), "history.sqlite"), {
          readOnly: true,
        });
        try {
          return database
            .prepare(
              "SELECT namespace, object_id, codec, bytes FROM canonical_objects ORDER BY namespace, object_id",
            )
            .all();
        } finally {
          database.close();
        }
      };
      // The same opening and successor, committed by a history that restarts between them and by
      // one that does not. The successor keeps every artifact but one piece.
      const run = async (restart: boolean) => {
        let value = await prospective(
          sqliteStore({ mode: "serving", sessionId: "artifact-piece-reuse" }),
        );
        const opening = await commitDelivered(value.history, requestOf(value.requestValue, pieces));
        if (restart) {
          await value.history.close();
          const store = reopenStore(value.store);
          const history = createAcceptedProjectHistory({ store });
          expect((await history.recover()).kind).toBe("recovered");
          value = { ...value, store, history };
        }
        const successor = await noChangeSuccessor(value, opening.committed, 232);
        const next = [...pieces];
        next[3] = piece("changed-piece");
        const previous = opening.committed.accepted;
        if (restart) {
          // Other bytes under a loaded artifact's id are not that artifact: refused, not reused.
          const altered = next.map((row, index) =>
            index === 0 ? { ...row, bytes: encoder.encode("not-the-piece") } : row,
          );
          expect(
            await value.history.commit(requestOf(successor, altered, previous), signal),
          ).toMatchObject({ kind: "refused" });
        }
        const { counts } = await commitDelivered(
          value.history,
          requestOf(successor, next, previous),
        );
        await value.history.close();
        historyStores.delete(value.store);
        return { counts, rows: storedRows(value.store) };
      };
      const warm = await run(false);
      const restarted = await run(true);
      // The restarted history never added the artifacts. Its first commit finds each unchanged
      // one's row by the piece id the head load read (an interpreted id's from its reference row),
      // as many as the warm commit takes from its committed publication or finds by carrier, and
      // neither encodes nor reads one back.
      const retained = "history.commit.retained-publication-objects";
      const committedArtifacts = "history.commit.committed-artifacts";
      expect(restarted.counts.get(retained)).toBeGreaterThanOrEqual(
        pieces.length - 1 + unitArtifacts.length + 1,
      );
      expect(restarted.counts.get(committedArtifacts)).toBeUndefined();
      expect(warm.counts.get(committedArtifacts)).toBeGreaterThan(0);
      expect(restarted.counts.get(retained)).toBe(
        (warm.counts.get(retained) ?? 0) + warm.counts.get(committedArtifacts)!,
      );
      expect(restarted.counts.get("history.commit.durable-objects")).toBe(
        warm.counts.get("history.commit.durable-objects"),
      );
      expect(restarted.counts.get("history.committed-ids.durable.read-back")).toBeUndefined();
      // Both histories store the same objects, byte for byte.
      expect(restarted.rows.length).toBeGreaterThan(0);
      expect(restarted.rows).toEqual(warm.rows);
    });

    it("commits warm what a cold history commits: the last commit's publication taken as stored", async () => {
      const signal = new AbortController().signal;
      // An issuer binds its pieces' ids to their arrays, so history keeps those arrays; it copies
      // any other array.
      const piece = (text: string, bound = true) => {
        const bytes = encoder.encode(text);
        const id = hashCanonicalId("b3:", bytes);
        if (bound) bindContentIdToBytes(bytes, id);
        return { kind: "artifact" as const, id, bytes };
      };
      // Enough pieces for many id-list and retention chunks, so most of each stay unchanged.
      const opening = Array.from({ length: 300 }, (_, index) =>
        piece(`warm-cold-piece-${index}`, index % 60 !== 0),
      );
      const requestOf = (
        input: ReturnType<typeof acceptedMaterial>,
        sidecars: readonly ReturnType<typeof piece>[],
        previous?: AcceptedProjectRevisionV3,
      ) => {
        const { artifacts, intent } = deliveryOf(input, "warm-cold", previous);
        return {
          ...input,
          sidecars: [
            ...input.sidecars,
            ...artifacts,
            recordArtifact,
            ...partArtifacts,
            ...unitArtifacts,
            ...sidecars,
          ],
          deliveryIntent: projectDeliveryIntentV4({
            ...intent({ clientRecordId: recordArtifact.id, serverRecordId: null, unitIds }),
            content: { kind: "install-required", expectedWorkspaceRevision: null },
            serverPieceIds: sidecars.map((row) => row.id).sort(),
          }),
        };
      };
      const storedRows = (store: SqliteAcceptedHistoryStore) => {
        const database = new DatabaseSync(join(historyRoot(store), "history.sqlite"), {
          readOnly: true,
        });
        try {
          return {
            objects: database
              .prepare(
                "SELECT namespace, object_id, codec, bytes FROM canonical_objects ORDER BY namespace, object_id",
              )
              .all(),
            entries: database.prepare("SELECT * FROM accepted_entries ORDER BY sequence").all(),
          };
        } finally {
          database.close();
        }
      };
      type Value = Awaited<ReturnType<typeof prospective>>;
      type Accepted = Awaited<ReturnType<Value["history"]["commit"]>> & { kind: "accepted" };
      /**
       * Opening, then successors whose pieces change one module, add one, remove one and move one
       * (a new id for equal text elsewhere), a refused attempt, one left undelivered and superseded,
       * an asset added, and one after a restart. `cold` reopens the history before every commit,
       * so none takes a predecessor's publication.
       */
      const run = async (cold: boolean) => {
        let value: Value = await prospective(
          sqliteStore({ mode: "serving", sessionId: "warm-cold-publication" }),
        );
        const reopen = async () => {
          await value.history.close();
          const store = reopenStore(value.store);
          const history = createAcceptedProjectHistory({ store });
          expect((await history.recover()).kind).toBe("recovered");
          value = { ...value, store, history };
        };
        const ids: string[] = [];
        const committedArtifacts: (number | undefined)[] = [];
        let pieces = opening;
        const commit = async (
          request: ReturnType<typeof requestOf>,
          deliver = true,
        ): Promise<Accepted> => {
          const { value: committed, counts } = await counted(() =>
            value.history.commit(request, signal),
          );
          if (committed.kind !== "accepted")
            throw new Error(`expected acceptance: ${JSON.stringify(committed)}`);
          if (deliver)
            await value.history.completeDelivery({
              acceptedRevisionId: committed.accepted.acceptedRevisionId,
              acceptedRecordId: committed.accepted.acceptedRecordId,
              deliveryIntentId: committed.accepted.deliveryIntentId!,
            });
          ids.push(committed.accepted.acceptedRecordId);
          committedArtifacts.push(counts.get("history.commit.committed-artifacts"));
          return committed;
        };
        let head = await commit(requestOf(value.requestValue, pieces));
        const successor = async (next: typeof pieces, ordinal: number, deliver = true) => {
          if (cold) await reopen();
          const input = await noChangeSuccessor(value, head, ordinal);
          head = await commit(requestOf(input, next, head.accepted), deliver);
          pieces = next;
        };
        // A module changed: one piece's bytes, under a new id.
        await successor(
          pieces.map((row, index) => (index === 100 ? piece("warm-cold-changed") : row)),
          240,
        );
        // A module added and one removed.
        await successor([...pieces, piece("warm-cold-added")], 241);
        await successor(
          pieces.filter((_, index) => index !== 5),
          242,
        );
        // A module moved: its text under a new path is a new piece; the old one goes.
        await successor(
          [...pieces.filter((_, index) => index !== 7), piece("warm-cold-piece-7 moved")],
          243,
        );
        // A refused attempt (other bytes under a committed piece's id) installs nothing; the next
        // commit takes its own predecessor's publication.
        if (cold) await reopen();
        const refusedInput = await noChangeSuccessor(value, head, 244);
        const altered = requestOf(refusedInput, pieces, head.accepted);
        expect(
          await value.history.commit(
            {
              ...altered,
              sidecars: altered.sidecars.map((row) =>
                row.id === pieces[0]!.id ? { ...row, bytes: encoder.encode("not-the-piece") } : row,
              ),
            },
            signal,
          ),
        ).toMatchObject({ kind: "refused" });
        await successor(
          pieces.map((row, index) => (index === 200 ? piece("warm-cold-after-refusal") : row)),
          245,
        );
        // A revision left undelivered, then superseded by its successor.
        await successor(
          pieces.map((row, index) => (index === 20 ? piece("warm-cold-undelivered") : row)),
          246,
          false,
        );
        await successor(
          pieces.map((row, index) => (index === 21 ? piece("warm-cold-superseding") : row)),
          247,
        );
        // An asset change: a successor whose asset delta adds `public/logo.txt`.
        if (cold) await reopen();
        const changedAssets = {
          revision: 1 as const,
          assets: [{ path: "public/logo.txt", bytes: encoder.encode("warm-cold logo") }],
        };
        const next = normalizedFixture(source, changedAssets);
        const assetRequest = prospectiveAcceptedOccurrenceRequestV2({
          revision: 2,
          kind: "successor",
          from: { head: head.accepted.head, acceptedRevisionId: head.accepted.acceptedRevisionId },
          sourceDelta: {
            revision: 1,
            fromSourceManifestId: head.accepted.sourceManifestId,
            mutations: [],
          },
          assetDelta: {
            revision: 1,
            fromAssetManifestId: head.accepted.projectAssetManifestId,
            mutations: changedAssets.assets.map((asset) => ({
              path: asset.path,
              before: null,
              after: { bytes: asset.bytes },
            })),
          },
          normalizedProjectRevisionId: next.normalized.normalizedProjectRevisionId,
          headProjectId: next.normalized.normalizedProjectRevisionId,
        });
        const projected = await value.history.projectOccurrence(assetRequest, signal);
        if (projected.kind !== "projected") throw new Error("expected the asset projection");
        value = {
          ...value,
          normalized: next.normalized,
          manifest: next.manifest,
          normalizedNodes: next.normalizedNodes,
          normalizedMaterial: next.normalizedMaterial,
          authoredSiteProject: next.authoredSiteProject,
        };
        const assetInput = acceptedMaterial(value, assetRequest, projected, `pci1_b3:${hex(248)}`);
        const changedPiece = pieces.map((row, index) =>
          index === 30 ? piece("warm-cold-with-asset") : row,
        );
        head = await commit(requestOf(assetInput, changedPiece, head.accepted));
        pieces = changedPiece;
        // The first commit after a restart.
        await reopen();
        await successor(
          pieces.map((row, index) => (index === 250 ? piece("warm-cold-after-restart") : row)),
          249,
        );
        await successor(
          pieces.map((row, index) => (index === 251 ? piece("warm-cold-last") : row)),
          250,
        );
        await value.history.close();
        historyStores.delete(value.store);
        return { ids, committedArtifacts, rows: storedRows(value.store) };
      };
      const warm = await run(false);
      const cold = await run(true);
      // Warm commits take the unchanged pieces, units and chunks from their predecessor; the
      // opening and the first commit after the restart have none, as every cold commit.
      expect(cold.committedArtifacts.every((count) => count === undefined)).toBe(true);
      expect(warm.committedArtifacts[0]).toBeUndefined();
      expect(warm.committedArtifacts.at(-2)).toBeUndefined();
      for (const [index, count] of warm.committedArtifacts.entries()) {
        if (index === 0 || index === warm.committedArtifacts.length - 2) continue;
        expect(count).toBeGreaterThanOrEqual(opening.length - 10);
      }
      // Both store the same records, entries and objects, byte for byte.
      expect(warm.ids).toEqual(cold.ids);
      expect(warm.rows.entries.length).toBe(warm.ids.length);
      expect(warm.rows).toEqual(cold.rows);
    }, 60_000);

    it("takes a bound content array without hashing it and hashes a copy", async () => {
      const commitCounting = async (copy: boolean) => {
        const value = await prospective(sqliteStore({ mode: "serving" }));
        const { artifacts, intent } = deliveryOf(
          value.requestValue,
          copy ? "content-copy" : "content-bound",
        );
        // The issuer hashed exactly these arrays to their ids.
        for (const artifact of artifacts) bindContentIdToBytes(artifact.bytes, artifact.id);
        const sent = copy
          ? artifacts.map((artifact) => ({ ...artifact, bytes: Uint8Array.from(artifact.bytes) }))
          : artifacts;
        let hashed = 0;
        const global = globalThis as { __karstWorkSinkV1?: unknown };
        global.__karstWorkSinkV1 = {
          count: (name: string, amount = 1) => {
            if (name === "history.artifact-id-hashed") hashed += amount;
          },
          span: () => undefined,
          mark: () => undefined,
        };
        try {
          const committed = await value.history.commit(
            {
              ...value.requestValue,
              sidecars: [
                ...value.requestValue.sidecars,
                ...sent,
                recordArtifact,
                ...partArtifacts,
                ...unitArtifacts,
              ],
              deliveryIntent: intent({
                clientRecordId: recordArtifact.id,
                serverRecordId: null,
                unitIds,
              }),
            },
            new AbortController().signal,
          );
          expect(committed.kind).toBe("accepted");
        } finally {
          delete global.__karstWorkSinkV1;
        }
        return hashed;
      };
      const bound = await commitCounting(false);
      // The copies carry no binding, so each content artifact is hashed once more.
      expect(await commitCounting(true)).toBe(bound + 4);
    });

    it("hands out detached reads of a committed bound artifact array", async () => {
      const value = await prospective(sqliteStore({ mode: "serving" }));
      const { artifacts, intent } = deliveryOf(value.requestValue, "content-bound");
      for (const artifact of artifacts) bindContentIdToBytes(artifact.bytes, artifact.id);
      const produced = artifacts.map((artifact) => Uint8Array.from(artifact.bytes));
      const committed = await value.history.commit(
        {
          ...value.requestValue,
          sidecars: [
            ...value.requestValue.sidecars,
            ...artifacts,
            recordArtifact,
            ...partArtifacts,
            ...unitArtifacts,
          ],
          deliveryIntent: intent({
            clientRecordId: recordArtifact.id,
            serverRecordId: null,
            unitIds,
          }),
        },
        new AbortController().signal,
      );
      if (committed.kind !== "accepted") throw new Error("expected accepted opening");
      const loaded = await value.history.loadAcceptedRevision(committed.accepted);
      if (loaded.kind !== "loaded") throw new Error("expected the accepted material to load");
      for (const [index, artifact] of artifacts.entries()) {
        const read = loaded.material.sidecars.find((sidecar) => sidecar.id === artifact.id)!.bytes;
        expect(read).not.toBe(artifact.bytes);
        read.fill(0xff);
        // A reader's write reaches neither the producer's array nor a later read.
        expect(artifact.bytes).toEqual(produced[index]);
        expect(
          loaded.material.sidecars.find((sidecar) => sidecar.id === artifact.id)!.bytes,
        ).toEqual(produced[index]);
      }
    });

    it("refuses recovery with a missing unit as KST_HISTORY_INTEGRITY_FAILED missing-closure naming the unit", async () => {
      const value = await prospective(sqliteStore({ mode: "serving" }));
      const { artifacts, intent } = deliveryOf(value.requestValue, "interpreted-missing");
      const committed = await value.history.commit(
        {
          ...value.requestValue,
          sidecars: [
            ...value.requestValue.sidecars,
            ...artifacts,
            recordArtifact,
            ...partArtifacts,
            ...unitArtifacts,
          ],
          deliveryIntent: intent({
            clientRecordId: recordArtifact.id,
            serverRecordId: null,
            unitIds,
          }),
        },
        new AbortController().signal,
      );
      if (committed.kind !== "accepted") throw new Error("expected accepted opening");
      const root = historyRoot(value.store);
      await value.history.close();
      historyStores.delete(value.store);

      const missing = unitArtifacts[1]!;
      const database = new DatabaseSync(join(root, "history.sqlite"));
      expect(
        database
          .prepare(
            `DELETE FROM canonical_objects WHERE namespace = 'artifact-piece' AND object_id = ?`,
          )
          .run(hashCanonicalId("b3:", missing.bytes)).changes,
      ).toBe(1);
      database.close();

      const store = SqliteAcceptedHistoryStore.open(root);
      historyStores.add(store);
      historyStoreRoots.set(store, root);
      const reopened = createAcceptedProjectHistory({ store });
      expect(await reopened.recover()).toMatchObject({ kind: "recovered" });
      // Nothing recompiles: the load holds with the unit's id and returns no material.
      expect(await reopened.loadAcceptedRevision(committed.accepted)).toMatchObject({
        kind: "held",
        diagnostics: [
          {
            code: "KST_HISTORY_INTEGRITY_FAILED",
            repair: {
              params: {
                component: "accepted-history-integrity",
                reason: "missing-closure",
                artifactId: missing.id,
              },
            },
          },
        ],
      });
    });

    it("names a missing server artifact on each closure read", async () => {
      const value = await prospective(sqliteStore({ mode: "serving" }));
      const { artifacts, intent } = deliveryOf(value.requestValue, "server-missing");
      const committed = await value.history.commit(
        {
          ...value.requestValue,
          sidecars: [
            ...value.requestValue.sidecars,
            ...artifacts,
            recordArtifact,
            ...partArtifacts,
            ...unitArtifacts,
          ],
          deliveryIntent: intent({
            clientRecordId: recordArtifact.id,
            serverRecordId: null,
            unitIds,
          }),
        },
        new AbortController().signal,
      );
      if (committed.kind !== "accepted") throw new Error("expected accepted opening");
      const root = historyRoot(value.store);
      await value.history.close();
      historyStores.delete(value.store);
      const server = artifacts[1]!;
      const database = new DatabaseSync(join(root, "history.sqlite"));
      expect(
        database
          .prepare(
            `DELETE FROM canonical_objects WHERE namespace = 'artifact-piece' AND object_id = ?`,
          )
          .run(hashCanonicalId("b3:", server.bytes)).changes,
      ).toBe(1);
      database.close();
      const missing = {
        kind: "held",
        diagnostics: [
          {
            code: "KST_HISTORY_INTEGRITY_FAILED",
            repair: { params: { reason: "missing-closure", artifactId: server.id } },
          },
        ],
      };
      const open = async () => {
        const store = SqliteAcceptedHistoryStore.open(root);
        historyStores.add(store);
        historyStoreRoots.set(store, root);
        return createAcceptedProjectHistory({ store });
      };
      // A cold history: the full load and the projection-basis read behind a path read.
      const loading = await open();
      expect(await loading.loadAcceptedRevision(committed.accepted)).toMatchObject(missing);
      await loading.close();
      const reading = await open();
      expect(await reading.readSourcePaths(committed.accepted, ["src/a.ts"])).toMatchObject(
        missing,
      );
      await reading.close();
    });

    // Delivery readers (`retainedProjectPublicationFromAcceptedRevision`) hash no sidecar: this
    // pairing hash is what refuses a damaged delivery artifact.
    it("holds a full load whose delivery artifact bytes no longer hash to their id", async () => {
      const value = await prospective(sqliteStore({ mode: "serving" }));
      const { artifacts, intent } = deliveryOf(value.requestValue, "server-damaged");
      const committed = await value.history.commit(
        {
          ...value.requestValue,
          sidecars: [
            ...value.requestValue.sidecars,
            ...artifacts,
            recordArtifact,
            ...partArtifacts,
            ...unitArtifacts,
          ],
          deliveryIntent: intent({
            clientRecordId: recordArtifact.id,
            serverRecordId: null,
            unitIds,
          }),
        },
        new AbortController().signal,
      );
      if (committed.kind !== "accepted") throw new Error("expected accepted opening");
      const root = historyRoot(value.store);
      await value.history.close();
      historyStores.delete(value.store);
      const server = artifacts[1]!;
      const damaged = Uint8Array.from(server.bytes);
      damaged[damaged.length - 2] ^= 1;
      const database = new DatabaseSync(join(root, "history.sqlite"));
      expect(
        database
          .prepare(
            `UPDATE canonical_objects SET bytes = ?
             WHERE namespace = 'artifact-piece' AND object_id = ?`,
          )
          .run(damaged, hashCanonicalId("b3:", server.bytes)).changes,
      ).toBe(1);
      database.close();
      const store = SqliteAcceptedHistoryStore.open(root);
      historyStores.add(store);
      historyStoreRoots.set(store, root);
      const reopened = createAcceptedProjectHistory({ store });
      expect(await reopened.recover()).toMatchObject({ kind: "recovered" });
      expect(await reopened.loadAcceptedRevision(committed.accepted)).toMatchObject({
        kind: "held",
        diagnostics: [
          {
            code: "KST_HISTORY_INTEGRITY_FAILED",
            repair: { params: { reason: "missing-closure", artifactId: server.id } },
          },
        ],
      });
      await reopened.close();
    });

    // The Node writer stores a delivery artifact of 4 KB or more as a zstd row. The browser
    // writes raw rows and reads no zstd row.
    describe("compressed delivery artifacts", () => {
      const serverBytes = encoder.encode("export const server = () => 1;\n".repeat(2_000));
      const commitLarge = async (store: SqliteAcceptedHistoryStore, name: string) => {
        const value = await prospective(store);
        const { artifacts, intent } = deliveryOf(value.requestValue, name);
        artifacts[1] = {
          kind: "artifact",
          id: hashCanonicalId("b3:", serverBytes),
          bytes: serverBytes,
        };
        const committed = await value.history.commit(
          {
            ...value.requestValue,
            sidecars: [
              ...value.requestValue.sidecars,
              ...artifacts,
              recordArtifact,
              ...partArtifacts,
              ...unitArtifacts,
            ],
            deliveryIntent: intent({
              clientRecordId: recordArtifact.id,
              serverRecordId: null,
              unitIds,
            }),
          },
          new AbortController().signal,
        );
        if (committed.kind !== "accepted") throw new Error("expected accepted opening");
        const root = historyRoot(value.store);
        await value.history.close();
        historyStores.delete(value.store);
        return { root, accepted: committed.accepted, id: artifacts[1].id };
      };
      const serverRow = (root: string, id: string) => {
        const database = new DatabaseSync(join(root, "history.sqlite"), { readOnly: true });
        try {
          return database
            .prepare(
              `SELECT codec, bytes FROM canonical_objects
               WHERE namespace = 'artifact-piece' AND object_id = ?`,
            )
            .get(id) as { codec: string; bytes: Uint8Array };
        } finally {
          database.close();
        }
      };
      const replaceServerRow = (root: string, id: string, bytes: Uint8Array) => {
        const database = new DatabaseSync(join(root, "history.sqlite"));
        try {
          database
            .prepare(
              `UPDATE canonical_objects SET codec = 'artifact-piece+zstd/1', bytes = ?
               WHERE namespace = 'artifact-piece' AND object_id = ?`,
            )
            .run(bytes, id);
        } finally {
          database.close();
        }
      };
      const corrupt = {
        kind: "held",
        diagnostics: [
          {
            code: "KST_HISTORY_INTEGRITY_FAILED",
            repair: {
              params: { component: "accepted-history-integrity", reason: "corrupt-closure" },
            },
          },
        ],
      };

      it("loads a compressed artifact after reopen and holds a damaged frame", async () => {
        const { root, accepted, id } = await commitLarge(
          sqliteStore({ mode: "serving" }),
          "server-compressed",
        );
        const row = serverRow(root, id);
        expect(row.codec).toBe("artifact-piece+zstd/1");
        expect(row.bytes.byteLength).toBeLessThan(serverBytes.byteLength / 10);
        const reopened = createAcceptedProjectHistory({ store: openAt(root) });
        expect(await reopened.recover()).toMatchObject({ kind: "recovered" });
        const loaded = await reopened.loadAcceptedRevision(accepted);
        if (loaded.kind !== "loaded") throw new Error("expected the compressed closure to load");
        expect(loaded.material.sidecars.find((sidecar) => sidecar.id === id)?.bytes).toEqual(
          serverBytes,
        );
        await reopened.close();

        const damaged = Uint8Array.from(row.bytes);
        damaged[damaged.byteLength >> 1]! ^= 0x10;
        replaceServerRow(root, id, damaged);
        const held = createAcceptedProjectHistory({ store: openAt(root) });
        expect(await held.recover()).toMatchObject({ kind: "recovered" });
        expect(await held.loadAcceptedRevision(accepted)).toMatchObject(corrupt);
        await held.close();

        // A well-formed frame of other bytes decompresses; the load's own id checks refuse it.
        const other = encoder.encode("export const other = 2;\n".repeat(2_000));
        replaceServerRow(root, id, new Uint8Array(zstdCompressSync(other)));
        const substituted = createAcceptedProjectHistory({ store: openAt(root) });
        expect(await substituted.recover()).toMatchObject({ kind: "recovered" });
        expect(await substituted.loadAcceptedRevision(accepted)).toMatchObject(corrupt);
        await substituted.close();
      });

      it("commits the artifact raw and compresses it after its delivery completes", async () => {
        const store = sqliteStore({ mode: "serving" });
        const value = await prospective(store);
        const { artifacts, intent } = deliveryOf(value.requestValue, "server-deferred");
        const id = hashCanonicalId("b3:", serverBytes);
        artifacts[1] = { kind: "artifact", id, bytes: serverBytes };
        const committed = await value.history.commit(
          {
            ...value.requestValue,
            sidecars: [
              ...value.requestValue.sidecars,
              ...artifacts,
              recordArtifact,
              ...partArtifacts,
              ...unitArtifacts,
            ],
            deliveryIntent: intent({
              clientRecordId: recordArtifact.id,
              serverRecordId: null,
              unitIds,
            }),
          },
          new AbortController().signal,
        );
        if (committed.kind !== "accepted" || committed.accepted.deliveryIntentId === undefined)
          throw new Error("expected accepted opening");
        const root = historyRoot(store);
        // No compression runs before the COMMIT: the row is raw until the delivery completes.
        expect(serverRow(root, id)).toEqual({ codec: "artifact-piece/1", bytes: serverBytes });
        expect(
          await value.history.completeDelivery({
            acceptedRevisionId: committed.accepted.acceptedRevisionId,
            acceptedRecordId: committed.accepted.acceptedRecordId,
            deliveryIntentId: committed.accepted.deliveryIntentId,
          }),
        ).toBe(true);
        expect(serverRow(root, id).codec).toBe("artifact-piece/1");
        await vi.waitFor(() => expect(serverRow(root, id).codec).toBe("artifact-piece+zstd/1"), {
          timeout: 5_000,
        });
        const loaded = await value.history.loadAcceptedRevision(committed.accepted);
        if (loaded.kind !== "loaded") throw new Error("expected the closure to load");
        expect(loaded.material.sidecars.find((sidecar) => sidecar.id === id)?.bytes).toEqual(
          serverBytes,
        );
        await value.history.close();
        historyStores.delete(store);
        const reopened = createAcceptedProjectHistory({ store: openAt(root) });
        expect(await reopened.recover()).toMatchObject({ kind: "recovered" });
        const reloaded = await reopened.loadAcceptedRevision(committed.accepted);
        if (reloaded.kind !== "loaded") throw new Error("expected the compressed closure to load");
        expect(reloaded.material.sidecars.find((sidecar) => sidecar.id === id)?.bytes).toEqual(
          serverBytes,
        );
        await reopened.close();
      });

      it("compresses undelivered commits' rows once 8 MiB wait raw", async () => {
        const store = sqliteStore({ mode: "serving" });
        const value = await prospective(store);
        const root = historyRoot(store);
        const large = (seed: string) =>
          encoder.encode(`export const ${seed} = () => 1;\n`.repeat(150_000));
        // No delivery completes: each commit supersedes the last pending one.
        const commitUndelivered = async (
          material: ReturnType<typeof acceptedMaterial>,
          name: string,
          bytes: Uint8Array<ArrayBuffer>,
          previous?: AcceptedProjectRevisionV3,
        ) => {
          const { artifacts, intent } = deliveryOf(material, name, previous);
          artifacts[1] = { kind: "artifact", id: hashCanonicalId("b3:", bytes), bytes };
          const committed = await value.history.commit(
            {
              ...material,
              sidecars: [
                ...material.sidecars,
                ...artifacts,
                recordArtifact,
                ...partArtifacts,
                ...unitArtifacts,
              ],
              deliveryIntent: intent({
                clientRecordId: recordArtifact.id,
                serverRecordId: null,
                unitIds,
              }),
            },
            new AbortController().signal,
          );
          if (committed.kind !== "accepted") throw new Error(`expected acceptance: ${name}`);
          return { committed, id: artifacts[1].id };
        };
        const first = await commitUndelivered(value.requestValue, "cap-h1", large("first"));
        // 4.4 MiB raw is under the cap: nothing compresses without a delivery.
        await new Promise((resolve) => setTimeout(resolve, 400));
        expect(serverRow(root, first.id).codec).toBe("artifact-piece/1");
        const second = await commitUndelivered(
          await noChangeSuccessor(value, first.committed, 263),
          "cap-h2",
          large("second"),
          first.committed.accepted,
        );
        await vi.waitFor(
          () => {
            expect(serverRow(root, first.id).codec).toBe("artifact-piece+zstd/1");
            expect(serverRow(root, second.id).codec).toBe("artifact-piece+zstd/1");
          },
          { timeout: 5_000 },
        );
        expect(store.uncompressedBytes()).toBe(0);
        await value.history.close();
        historyStores.delete(store);
      });

      it("writes the artifact raw in the browser and holds a compressed row there", async () => {
        const browser = browserStore("serving");
        const { root, accepted, id } = await commitLarge(browser.store, "server-browser");
        expect(serverRow(root, id)).toEqual({ codec: "artifact-piece/1", bytes: serverBytes });
        replaceServerRow(root, id, new Uint8Array(zstdCompressSync(serverBytes)));
        const store = SqliteAcceptedHistoryStore.open(root, undefined, browser.database);
        historyStores.add(store);
        const reopened = createAcceptedProjectHistory({ store });
        expect(await reopened.recover()).toMatchObject({ kind: "recovered" });
        expect(await reopened.loadAcceptedRevision(accepted)).toMatchObject(corrupt);
        await reopened.close();
      });
    });

    it("leaves the predecessor current when a successor's interpreted write is interrupted", async () => {
      const store = sqliteStore({ mode: "serving" });
      let failNext = false;
      const value = await prospective(store);
      interceptCommits(store, (input, commit) => {
        if (failNext) throw new Error("simulated interrupted write");
        return commit(input);
      });
      const opening = deliveryOf(value.requestValue, "interpreted-h1");
      const h1 = await value.history.commit(
        {
          ...value.requestValue,
          sidecars: [
            ...value.requestValue.sidecars,
            ...opening.artifacts,
            recordArtifact,
            ...partArtifacts,
            ...unitArtifacts,
          ],
          deliveryIntent: opening.intent({
            clientRecordId: recordArtifact.id,
            serverRecordId: null,
            unitIds,
          }),
        },
        new AbortController().signal,
      );
      if (h1.kind !== "accepted" || h1.accepted.deliveryIntentId === undefined)
        throw new Error("expected H1");
      expect(
        await value.history.completeDelivery({
          acceptedRevisionId: h1.accepted.acceptedRevisionId,
          acceptedRecordId: h1.accepted.acceptedRecordId,
          deliveryIntentId: h1.accepted.deliveryIntentId,
        }),
      ).toBe(true);

      const nextUnit = unitBytes("src/Next.tsx");
      const nextRecord = recordOf([
        { path: "src/App.tsx", bytes: units[0]! },
        { path: "src/Next.tsx", bytes: nextUnit },
      ]);
      const candidate = await noChangeSuccessor(value, h1, 252);
      const successor = deliveryOf(candidate, "interpreted-h2", h1.accepted);
      failNext = true;
      const h2 = await value.history.commit(
        {
          ...candidate,
          sidecars: [
            ...candidate.sidecars,
            ...successor.artifacts,
            {
              kind: "artifact" as const,
              id: nextRecord.id as `b3:${string}`,
              bytes: nextRecord.bytes,
            },
            unitArtifacts[0]!,
            {
              kind: "artifact" as const,
              id: nfUnitIdOf(nextUnit) as `b3:${string}`,
              bytes: nextUnit,
            },
          ],
          deliveryIntent: successor.intent({
            clientRecordId: nextRecord.id as `b3:${string}`,
            serverRecordId: null,
            unitIds: [unitArtifacts[0]!.id, nfUnitIdOf(nextUnit) as `b3:${string}`].sort(),
          }),
        },
        new AbortController().signal,
      );
      expect(h2.kind).not.toBe("accepted");
      expect(value.history.accepted()).toEqual(h1.accepted);
      const root = historyRoot(value.store);
      await value.history.close();
      historyStores.delete(value.store);
      const reopened = createAcceptedProjectHistory({ store: openAt(root) });
      expect(await reopened.recover()).toMatchObject({
        kind: "recovered",
        accepted: { acceptedRecordId: h1.accepted.acceptedRecordId },
      });
      const loaded = await reopened.loadAcceptedRevision(h1.accepted);
      if (loaded.kind !== "loaded") throw new Error("expected the predecessor to load");
      expect(loaded.material.deliveryIntent?.interpreted?.clientRecordId).toBe(record.id);
      await reopened.close();
    });

    it("runs a delivery's due WAL checkpoint after a delay, or first in the next acceptance", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const store = sqliteStore({ mode: "serving" });
        const steps: string[] = [];
        store.walCheckpointDue = () => true;
        store.checkpointWal = () => void steps.push("checkpoint");
        const value = await prospective(store);
        interceptCommits(store, (input, commit) => {
          steps.push("commit");
          return commit(input);
        });
        const acceptDelivered = async (
          material: ReturnType<typeof acceptedMaterial>,
          name: string,
          previous?: AcceptedProjectRevisionV3,
        ) => {
          const { artifacts, intent } = deliveryOf(material, name, previous);
          const committed = await value.history.commit(
            {
              ...material,
              sidecars: [
                ...material.sidecars,
                ...artifacts,
                recordArtifact,
                ...partArtifacts,
                ...unitArtifacts,
              ],
              deliveryIntent: intent({
                clientRecordId: recordArtifact.id,
                serverRecordId: null,
                unitIds,
              }),
            },
            new AbortController().signal,
          );
          if (committed.kind !== "accepted" || committed.accepted.deliveryIntentId === undefined)
            throw new Error(`expected acceptance: ${JSON.stringify(committed)}`);
          expect(
            await value.history.completeDelivery({
              acceptedRevisionId: committed.accepted.acceptedRevisionId,
              acceptedRecordId: committed.accepted.acceptedRecordId,
              deliveryIntentId: committed.accepted.deliveryIntentId,
            }),
          ).toBe(true);
          return committed;
        };
        const h1 = await acceptDelivered(value.requestValue, "checkpoint-h1");
        // The acknowledgement is durable at once; its checkpoint waits past the browsers' fetches.
        expect(value.history.deliveryStatus()).toMatchObject({ kind: "complete" });
        expect(steps).toEqual(["commit"]);
        await vi.advanceTimersByTimeAsync(249);
        expect(steps).toEqual(["commit"]);
        await vi.advanceTimersByTimeAsync(1);
        expect(steps).toEqual(["commit", "checkpoint"]);
        const h2 = await acceptDelivered(
          await noChangeSuccessor(value, h1, 261),
          "checkpoint-h2",
          h1.accepted,
        );
        // An acceptance that starts first runs the waiting checkpoint before its COMMIT, once.
        await acceptDelivered(
          await noChangeSuccessor(value, h2, 262),
          "checkpoint-h3",
          h2.accepted,
        );
        await vi.advanceTimersByTimeAsync(250);
        expect(steps).toEqual([
          "commit",
          "checkpoint",
          "commit",
          "checkpoint",
          "commit",
          "checkpoint",
        ]);
        await value.history.close();
      } finally {
        vi.useRealTimers();
      }
    });
  });
  it("updates one path in a large asset population with bounded tree and WAL work", async () => {
    const png = (value: number) =>
      Uint8Array.of(
        0x89,
        0x50,
        0x4e,
        0x47,
        0x0d,
        0x0a,
        0x1a,
        0x0a,
        0,
        0,
        0,
        13,
        0x49,
        0x48,
        0x44,
        0x52,
        value,
      );
    const openingAssets = {
      revision: 1 as const,
      assets: Array.from({ length: 256 }, (_, index) => ({
        path: `public/a${index.toString().padStart(3, "0")}.png`,
        bytes: png(index % 250),
      })),
    };
    const value = await prospective(undefined, source, openingAssets);
    const opening = await value.history.commit(value.requestValue, new AbortController().signal);
    if (opening.kind !== "accepted") throw new Error("expected opening");
    const selected = savedProjectAssetV1(
      openingAssets.assets[128]!.path,
      openingAssets.assets[128]!.bytes,
    );
    const replacement = png(251);
    const nextAssets = {
      revision: 1 as const,
      assets: openingAssets.assets.map((asset, index) =>
        index === 128 ? { path: asset.path, bytes: replacement } : asset,
      ),
    };
    const nextFixture = normalizedFixture(source, nextAssets);
    const priorNodeIds = new Set(value.normalizedNodes.map((node) => node.id));
    const nextState = {
      ...value,
      ...nextFixture,
      normalizedNodes: nextFixture.normalizedNodes.filter((node) => !priorNodeIds.has(node.id)),
    };
    const request = prospectiveAcceptedOccurrenceRequestV2({
      revision: 2,
      kind: "successor",
      from: {
        head: opening.accepted.head,
        acceptedRevisionId: opening.accepted.acceptedRevisionId,
      },
      sourceDelta: {
        revision: 1,
        fromSourceManifestId: opening.accepted.sourceManifestId,
        mutations: [],
      },
      assetDelta: {
        revision: 1,
        fromAssetManifestId: opening.accepted.projectAssetManifestId,
        mutations: [
          {
            path: selected.path,
            before: {
              contentId: selected.contentId,
              byteLength: selected.byteLength,
              mimeType: selected.mimeType,
            },
            after: { bytes: replacement },
          },
        ],
      },
      normalizedProjectRevisionId: nextState.normalized.normalizedProjectRevisionId,
      headProjectId: nextState.normalized.normalizedProjectRevisionId,
    });
    const projected = await value.history.projectOccurrence(request, new AbortController().signal);
    if (projected.kind !== "projected") throw new Error("expected projection");
    const completeRows = openingAssets.assets.map((asset, index) =>
      savedProjectAssetV1(asset.path, index === 128 ? replacement : asset.bytes),
    );
    const completeTree = buildProjectAssetTreeV1(completeRows);
    const completeManifest = projectAssetManifestV1({
      revision: 1,
      assetCount: completeRows.length,
      totalByteLength: completeRows.reduce((total, row) => total + row.byteLength, 0),
      root: completeTree.root === null ? null : projectAssetRootIdV1(completeTree.root),
    });
    expect(projected.occurrence.projectAssetManifestId).toBe(completeManifest.manifestId);
    // Projection reads only the changed path's manifest nodes, regardless of the retained asset
    // population; the request carries the changed asset, hashed once when it was issued.
    expect(projected.work.assetManifestNodesRead).toBeLessThan(24);
    const committed = await value.history.commit(
      acceptedMaterial(nextState, request, projected, `pci1_b3:${hex(165)}`),
      new AbortController().signal,
    );
    if (committed.kind !== "accepted") throw new Error("expected successor");
    expect(committed.work.assetBlobsWritten).toBe(0);
    expect(committed.work.assetManifestNodesWritten).toBeLessThan(24);
    expect(committed.work.normalizedTreeNodesWritten).toBeLessThan(26);
    expect(value.store.readCurrentSnapshot()!.entryBytes.byteLength).toBeLessThan(16_384);
    const obsoleteNormalized = {
      ...value,
      normalizedNodes: [],
      normalizedMaterial: [],
    };
    const staleClosure = await noChangeSuccessor(obsoleteNormalized, committed, 166);
    expect(await value.history.commit(staleClosure, new AbortController().signal)).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED" }],
    });
    expect(value.history.accepted()).toEqual(committed.accepted);
  }, 30_000);
  it("reloads exact source, NF, stylesheet, and asset bytes after restart", async () => {
    const files = {
      revision: 1 as const,
      files: [
        {
          path: "src/a.ts",
          kind: "module" as const,
          bytes: new TextEncoder().encode("export const a = 1"),
        },
        {
          path: "src/style.css",
          kind: "stylesheet" as const,
          bytes: new TextEncoder().encode(".a{color:red}"),
        },
      ],
    };
    const images = {
      revision: 1 as const,
      assets: [
        {
          path: "public/a.png",
          bytes: Uint8Array.of(
            0x89,
            0x50,
            0x4e,
            0x47,
            0x0d,
            0x0a,
            0x1a,
            0x0a,
            0,
            0,
            0,
            13,
            0x49,
            0x48,
            0x44,
            0x52,
            1,
          ),
        },
      ],
    };
    const value = await prospective(sqliteStore({ sessionId: "nf-closure" }), files, images);
    const accepted = await value.history.commit(value.requestValue, new AbortController().signal);
    if (accepted.kind !== "accepted") throw new Error("expected opening");
    await value.history.close();
    const restartedStore = reopenStore(value.store);
    const restarted = createAcceptedProjectHistory({
      store: restartedStore,
    });
    nfDecodeProbe.ids.length = 0;
    expect(await restarted.recover()).toMatchObject({
      kind: "recovered",
      accepted: accepted.accepted,
    });
    const loaded = await restarted.loadAcceptedRevision(accepted.accepted);
    if (loaded.kind !== "loaded") throw new Error("expected material load");
    // Loading trusts the stored NF material; its consumers decode it when they use it.
    expect(nfDecodeProbe.ids).toEqual([]);
    expect(loaded.material.source).toEqual({ ...files, dependencies: [] });
    expect(loaded.material.assets).toEqual(images);
    expect(
      [...loaded.material.normalized.material].sort((a, b) => a.kind.localeCompare(b.kind)),
    ).toEqual([...value.normalizedMaterial].sort((a, b) => a.kind.localeCompare(b.kind)));
    for (const item of loaded.material.normalized.material) {
      const exactBytes = Uint8Array.from(item.bytes);
      item.bytes.fill(0);
      expect(item.bytes).toEqual(exactBytes);
    }
    const beforeRepeatedLoad = restartedStore.workSnapshot();
    const repeated = await restarted.loadAcceptedRevision(accepted.accepted);
    expect(repeated).toMatchObject({
      kind: "loaded",
      material: { source: files, assets: images },
      // The retained material is kept with its row value: the repeated load reads no row.
      work: { nodesRead: 0 },
    });
    expect(restartedStore.workSnapshot().entriesDecoded).toBe(beforeRepeatedLoad.entriesDecoded);
    const sources = await restarted.readSourcePaths(accepted.accepted, [
      "src/a.ts",
      "src/style.css",
    ]);
    if (sources.kind !== "loaded") throw new Error("expected source load");
    expect(sources.files.map(({ path, bytes }) => ({ path, bytes }))).toEqual(
      files.files.map(({ path, bytes }) => ({ path, bytes })),
    );
  }, 30_000);
  // Recovery installs no predecessor state, so the first commit after it loads the head.
  /**
   * An opening, a restart, and the successor candidate the restarted history commits. `alter`
   * runs on the closed SQLite database before the restart.
   */
  /** `open` opens the restarted history over the reopened store (by default with synchronous durability). */
  async function restartedSuccessor(
    alter?: (database: DatabaseSync) => void,
    open: (store: SqliteAcceptedHistoryStore) => ReturnType<typeof createAcceptedProjectHistory> = (
      store,
    ) => createAcceptedProjectHistory({ store }),
  ) {
    const encoder = new TextEncoder();
    const openingSource = {
      revision: 1 as const,
      files: [
        { path: "src/a.ts", kind: "module" as const, bytes: encoder.encode("export const a = 1") },
      ],
    };
    const noAssets = { revision: 1 as const, assets: [] };
    const value = await prospective(
      sqliteStore({ sessionId: "restart-successor" }),
      openingSource,
      noAssets,
    );
    const opening = await value.history.commit(value.requestValue, new AbortController().signal);
    if (opening.kind !== "accepted") throw new Error("expected opening");
    await value.history.close();
    if (alter !== undefined) {
      const database = new DatabaseSync(join(historyRoot(value.store), "history.sqlite"));
      try {
        alter(database);
      } finally {
        database.close();
      }
    }
    const restartedStore = reopenStore(value.store);
    const restarted = open(restartedStore);
    expect(await restarted.recover()).toMatchObject({
      kind: "recovered",
      accepted: opening.accepted,
    });
    const before = (await buildCanonicalProjectSource(openingSource)).nodes.find(
      (node) => node.nodeKind === "leaf" && node.path === "src/a.ts",
    );
    if (before === undefined || before.nodeKind !== "leaf") throw new Error("expected source leaf");
    const nextSource = {
      revision: 1 as const,
      files: [
        { path: "src/a.ts", kind: "module" as const, bytes: encoder.encode("export const a = 2") },
      ],
    };
    const nextState = { ...value, history: restarted, ...normalizedFixture(nextSource, noAssets) };
    expect(nextState.normalized.normalizedProjectRevisionId).not.toBe(
      opening.accepted.normalizedProjectRevisionId,
    );
    const request = prospectiveAcceptedOccurrenceRequestV2({
      revision: 2,
      kind: "successor",
      from: {
        head: opening.accepted.head,
        acceptedRevisionId: opening.accepted.acceptedRevisionId,
      },
      sourceDelta: {
        revision: 1,
        fromSourceManifestId: opening.accepted.sourceManifestId,
        mutations: [
          {
            path: "src/a.ts",
            before: {
              kind: before.kind,
              contentId: before.contentId,
              byteLength: before.byteLength,
            },
            after: { kind: "module", bytes: nextSource.files[0]!.bytes },
          },
        ],
      },
      assetDelta: {
        revision: 1,
        fromAssetManifestId: opening.accepted.projectAssetManifestId,
        mutations: [],
      },
      normalizedProjectRevisionId: nextState.normalized.normalizedProjectRevisionId,
      headProjectId: nextState.normalized.normalizedProjectRevisionId,
    });
    const projected = await restarted.projectOccurrence(request, new AbortController().signal);
    if (projected.kind !== "projected")
      throw new Error(`expected projection: ${JSON.stringify(projected)}`);
    const candidate = acceptedMaterial(nextState, request, projected, `pci1_b3:${hex(211)}`);
    return { restarted, candidate };
  }

  /** Run `work` with a work sink installed: the counters it reports, by name. */
  async function counted<T>(work: () => Promise<T>) {
    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    global.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      return { value: await work(), counts };
    } finally {
      delete global.__karstWorkSinkV1;
    }
  }

  /** Three modules; only `src/a.ts` changes with `version`. */
  const versionedSource = (version: number) => ({
    revision: 1 as const,
    files: ["a", "b", "c"].map((name) => ({
      path: `src/${name}.ts`,
      kind: "module" as const,
      bytes: new TextEncoder().encode(`export const ${name} = ${name === "a" ? version : 0};`),
    })),
  });

  /** Sizes of the per-commit normalized and source-hash state history keeps. */
  function retainedHeadState(history: unknown) {
    const retained = history as Record<
      | "normalizedNodes"
      | "normalizedNodeAddresses"
      | "normalizedMaterial"
      | "normalizedMaterialAddresses"
      | "headSourceHashes",
      Map<string, unknown>
    > & { normalizedHead: unknown };
    return {
      nodes: retained.normalizedNodes.size,
      nodeAddresses: retained.normalizedNodeAddresses.size,
      material: retained.normalizedMaterial.size,
      materialAddresses: retained.normalizedMaterialAddresses.size,
      revisionRoots: retained.normalizedHead === null ? 0 : 1,
      sourceHashes: retained.headSourceHashes.size,
    };
  }

  /** `value` registered as the preparer registers its publications; its arrays then throw. */
  function registeredPublication<T extends ReturnType<typeof acceptedMaterial>["normalized"]>(
    value: T,
  ): T {
    const index = new Map(value.nodes.map((node) => [node.id, node]));
    const material = [...value.material].sort((left, right) =>
      canonicalBytewiseCompare(left.id, right.id),
    );
    let registered = false;
    const unread = (): never => {
      throw new Error("history read the publication's arrays");
    };
    const publication = Object.freeze({
      revision: value.revision,
      manifest: value.manifest,
      get nodes() {
        return registered ? unread() : value.nodes;
      },
      get material() {
        return registered ? unread() : material;
      },
    }) as unknown as T;
    registerNormalizedPublicationTreeV1(publication, {
      root:
        value.nodes.find((node) => normalizedProjectRootIdV2(node) === value.revision.root) ?? null,
      resolve: (id) => index.get(id)!,
    });
    registered = true;
    return publication;
  }

  /**
   * Commits successors of the current accepted head that move its source to a version of
   * `sourceOf`, each source delta the files that differ. Each publication is registered, as the
   * preparer's is, and its `nodes` and `material` throw once it is: history reads its tree through
   * the registration, and only what its head lacks. With `carryUnchangedFiles`, the unchanged modules
   * keep the authored-site files of the previous commit, as a session does, so each roster shares
   * their parts with its predecessor's.
   */
  function versionedCommits(
    value: Awaited<ReturnType<typeof prospective>>,
    carryUnchangedFiles = false,
    sourceOf: (version: number) => CompleteCanonicalProjectSourceV1 = versionedSource,
  ) {
    const versions = new Map<string, number>();
    versions.set(value.projected.occurrence.acceptedRevisionId, 0);
    const signal = new AbortController().signal;
    let carriedFiles = value.authoredSiteProject.files;
    return async (next: number, history = value.history) => {
      const head = history.accepted()!;
      const version = versions.get(head.acceptedRevisionId)!;
      const previous = normalizedFixture(sourceOf(version), assets);
      const beforeLeaves = new Map(
        (await buildCanonicalProjectSource(sourceOf(version))).nodes.flatMap((node) =>
          node.nodeKind === "leaf" ? [[node.path, node] as const] : [],
        ),
      );
      const nextSource = sourceOf(next);
      const nextFiles = new Map(nextSource.files.map((file) => [file.path, file]));
      const decoder = new TextDecoder();
      const priorBytes = new Map(sourceOf(version).files.map((file) => [file.path, file.bytes]));
      const mutations = [...new Set([...beforeLeaves.keys(), ...nextFiles.keys()])]
        .sort(canonicalBytewiseCompare)
        .flatMap((path) => {
          const prior = beforeLeaves.get(path);
          const after = nextFiles.get(path);
          const priorText = priorBytes.get(path);
          if (
            after !== undefined &&
            priorText !== undefined &&
            decoder.decode(priorText) === decoder.decode(after.bytes)
          )
            return [];
          return [
            {
              path,
              before:
                prior === undefined
                  ? null
                  : { kind: prior.kind, contentId: prior.contentId, byteLength: prior.byteLength },
              after: after === undefined ? null : { kind: after.kind, bytes: after.bytes },
            },
          ];
        });
      const fixture = normalizedFixture(nextSource, assets);
      const priorNodeIds = new Set(previous.normalizedNodes.map((node) => node.id));
      if (carryUnchangedFiles) {
        const carried = new Map(carriedFiles.map((file) => [file.path, file]));
        const changedPaths = new Set(mutations.map((row) => row.path));
        carriedFiles = fixture.authoredSiteProject.files.map((file) =>
          changedPaths.has(file.path) ? file : (carried.get(file.path) ?? file),
        );
      }
      const nextState = {
        ...value,
        ...fixture,
        ...(carryUnchangedFiles ? { authoredSiteProject: { files: carriedFiles } } : {}),
      };
      const request = prospectiveAcceptedOccurrenceRequestV2({
        revision: 2,
        kind: "successor",
        from: { head: head.head, acceptedRevisionId: head.acceptedRevisionId },
        sourceDelta: {
          revision: 1,
          fromSourceManifestId: head.sourceManifestId,
          mutations,
        },
        assetDelta: {
          revision: 1,
          fromAssetManifestId: head.projectAssetManifestId,
          mutations: [],
        },
        normalizedProjectRevisionId: fixture.normalized.normalizedProjectRevisionId,
        headProjectId: fixture.normalized.normalizedProjectRevisionId,
      });
      const projected = await history.projectOccurrence(request, signal);
      if (projected.kind !== "projected") throw new Error(JSON.stringify(projected));
      versions.set(projected.occurrence.acceptedRevisionId, next);
      const candidate = acceptedMaterial(nextState, request, projected, `pci1_b3:${hex(next + 1)}`);
      const { value: committed, counts } = await counted(() =>
        history.commit(
          { ...candidate, normalized: registeredPublication(candidate.normalized) },
          signal,
        ),
      );
      if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
      return {
        committed,
        counts,
        published: nextState.normalizedNodes.length,
        changed: fixture.normalizedNodes.filter((node) => !priorNodeIds.has(node.id)).length,
      };
    };
  }

  it("installs a one-module successor of a 300-file project in work bounded by the changed path", async () => {
    const wideSource = (version: number) => ({
      revision: 1 as const,
      files: [
        {
          path: "src/a.ts",
          kind: "module" as const,
          bytes: new TextEncoder().encode(`export const a = ${version};`),
        },
        ...Array.from({ length: 299 }, (_, index) => ({
          path: `src/m${index.toString().padStart(3, "0")}.ts`,
          kind: "module" as const,
          bytes: new TextEncoder().encode(`export const m${index} = ${index};`),
        })),
      ],
    });
    const value = await prospective(undefined, wideSource(0), assets);
    const opening = await value.history.commit(value.requestValue, new AbortController().signal);
    if (opening.kind !== "accepted") throw new Error("expected opening");
    const assetStates = (value.history as unknown as { assetStates: { get(id: string): unknown } })
      .assetStates;
    const openingAssets = assetStates.get(opening.accepted.projectAssetManifestId);
    const commitVersion = versionedCommits(value, false, wideSource);
    await commitVersion(1);
    const steady = retainedHeadState(value.history);
    expect(steady).toMatchObject({ material: 300, revisionRoots: 1, sourceHashes: 300 });
    for (const next of [2, 3]) {
      const { committed, counts, published, changed } = await commitVersion(next);
      // The publication is the whole tree, as the preparer's is. The changed path is the leaf
      // and its ancestors: the commit reads only those and the new leaf's material, and install
      // walks them, their siblings and the path they replaced.
      expect(published).toBe(599);
      // Rebuilt roster parts and part tree nodes are found by their durable ids, so the walk
      // still stops at the subtrees the head holds.
      expect(counts.get("history.commit.part-tree-nodes")).toBeLessThanOrEqual(24);
      expect(counts.get("history.commit.authored-site-parts")).toBeLessThanOrEqual(4);
      expect(changed).toBeLessThan(24);
      expect(counts.get("history.commit.normalized-nodes")).toBe(changed);
      expect(counts.get("history.commit.normalized-material")).toBe(1);
      const visits = counts.get("history.commit.install-visits")!;
      expect(visits).toBeGreaterThanOrEqual(2 * changed);
      expect(visits).toBeLessThanOrEqual(3 * changed + 2);
      expect(counts.get("history.source-hash-recomputed") ?? 0).toBe(0);
      expect(retainedHeadState(value.history)).toEqual(steady);
      // An asset-free successor keeps its predecessor's asset state.
      expect(committed.accepted.projectAssetManifestId).toBe(
        opening.accepted.projectAssetManifestId,
      );
      expect(assetStates.get(committed.accepted.projectAssetManifestId)).toBe(openingAssets);
    }
    // The head's retained tree is read from history's own nodes; a restart reads it from SQLite.
    const budgets: number[] = [];
    const observeBudget = (store: SqliteAcceptedHistoryStore) => {
      const retain = store.retainVerifiedDecodedView.bind(store);
      vi.spyOn(store, "retainVerifiedDecodedView").mockImplementation((input) => {
        budgets.push(input.bytes);
        return retain(input);
      });
    };
    observeBudget(value.store);
    const { committed: head } = await commitVersion(4);
    const sorted = (material: LoadedAcceptedProjectMaterialV2) => ({
      nodes: [...material.normalized.nodes].sort((a, b) => canonicalBytewiseCompare(a.id, b.id)),
      material: [...material.normalized.material]
        .map((item) => [item.kind, item.id, item.bytes] as const)
        .sort(([, a], [, b]) => canonicalBytewiseCompare(a, b)),
    });
    const live = await value.history.loadAcceptedRevision(head.accepted);
    if (live.kind !== "loaded") throw new Error(JSON.stringify(live));
    const view = sorted(live.material);
    expect([view.nodes.length, view.material.length]).toEqual([599, 300]);
    await value.history.close();
    const store = reopenStore(value.store);
    observeBudget(store);
    const restarted = createAcceptedProjectHistory({ store });
    expect(await restarted.recover()).toMatchObject({ kind: "recovered" });
    const loaded = await restarted.loadAcceptedRevision(head.accepted);
    if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
    expect(sorted(loaded.material)).toEqual(view);
    // The commit's budget for the retained material is the one a load computes.
    expect(budgets).toHaveLength(2);
    expect(budgets[0]).toBe(budgets[1]);
    await restarted.close();
  }, 60_000);

  it("stages a fixed number of retention, WAL and authored-site objects for a one-file successor at any size", async () => {
    const work: Record<string, number>[] = [];
    for (const size of [300, 500]) {
      // Version 4 changes the last module instead of `src/a.ts`; later versions change `src/a.ts`.
      const sizedSource = (version: number) => ({
        revision: 1 as const,
        files: Array.from({ length: size }, (_, index) => ({
          path: index === 0 ? "src/a.ts" : `src/m${index.toString().padStart(3, "0")}.ts`,
          kind: "module" as const,
          bytes: new TextEncoder().encode(
            index === 0
              ? `export const a = ${version === 4 ? 3 : version};`
              : `export const m${index} = ${index === size - 1 && version >= 4 ? 4 : index};`,
          ),
        })),
      });
      const store = sqliteStore();
      const commits: SqliteAcceptedHistoryCommitInput[] = [];
      const value = await prospective(store, sizedSource(0), assets);
      interceptCommits(store, (input, commit) => {
        commits.push(input);
        return commit(input);
      });
      const opening = await value.history.commit(value.requestValue, new AbortController().signal);
      if (opening.kind !== "accepted") throw new Error("expected opening");
      const commitVersion = versionedCommits(value, true, sizedSource);
      await commitVersion(1);
      const { committed, counts } = await commitVersion(2);
      const kinds = commits
        .at(-1)!
        .objects.map((object) => ownedSqliteAcceptedHistoryObjectValue(object)?.kind);
      const record = store.readStoredHistoryObject(
        store.readCurrentSnapshot()!.entry.recordObjectId,
      )!;
      const tree = (ids: readonly string[]): number =>
        ids.reduce((total, id) => {
          const object = store.readStoredHistoryObject(id)!;
          return object.kind === "retention-root" ? total + 1 + tree(object.roots) : total;
        }, 0);
      work.push({
        size,
        retentionObjects: tree(record.roots),
        retentionInserted: kinds.filter((kind) => kind === "retention-root").length,
        walObjectsInserted: kinds.filter(
          (kind) =>
            kind === "accepted-record" || kind === "accepted-transition" || kind === "assessment",
        ).length,
        closureRows: counts.get("history.commit.closure-rows")!,
        historyObjectsInserted: kinds.filter((kind) => kind !== undefined).length,
        objectsInserted: counts.get("history.sqlite.objects-written") ?? 0,
        objectSelects: counts.get("history.sqlite.commit.object-selects") ?? 0,
        retainedPublication: counts.get("history.commit.retained-publication-objects") ?? 0,
        treeNodesVisited: counts.get("history.commit.part-tree-nodes") ?? 0,
        authoredSitePartsVisited: counts.get("history.commit.authored-site-parts") ?? 0,
        publicationRows: counts.get("history.commit.publication-rows")!,
        entryBytes: store.readCurrentSnapshot()!.entryBytes.byteLength,
      });
      expect(committed.accepted.head.seq).toBe(2);
      await value.history.close();
      // A reopened history never added the carriers, but its first commit reads the head's trees
      // beside its own and registers their objects by durable id, so it stops at the same held
      // subtrees.
      const reopenedStore = reopenStore(store);
      const reopened = createAcceptedProjectHistory({ store: reopenedStore });
      expect((await reopened.recover()).kind).toBe("recovered");
      const readObject = reopenedStore.readObject.bind(reopenedStore);
      let rosterPartsRead = 0;
      let objectsRead = 0;
      vi.spyOn(reopenedStore, "readObject").mockImplementation((input) => {
        if (input.namespace === "authored-site-roster-part") rosterPartsRead += 1;
        objectsRead += 1;
        return readObject(input);
      });
      const { counts: reopenCounts } = await commitVersion(3, reopened);
      const reopenRosterPartsRead = rosterPartsRead;
      // A second commit changes another module, inside a subtree the first reused whole. Once the
      // later commits have read the head's tree on both paths (and storage confirmed the held
      // subtrees the last two commits did not touch), a commit there reads nothing.
      const { counts: secondCounts } = await commitVersion(4, reopened);
      await commitVersion(5, reopened);
      objectsRead = 0;
      await commitVersion(6, reopened);
      Object.assign(work.at(-1)!, {
        reopenRosterPartsRead,
        reopenRetainedPublication: reopenCounts.get("history.commit.retained-publication-objects"),
        reopenTreeNodesVisited: reopenCounts.get("history.commit.part-tree-nodes"),
        reopenPublicationRows: reopenCounts.get("history.commit.publication-rows"),
        secondTreeNodesVisited: secondCounts.get("history.commit.part-tree-nodes"),
        secondAuthoredSitePartsVisited: secondCounts.get("history.commit.authored-site-parts"),
        settledObjectsRead: objectsRead,
      });
      await reopened.close();
    }
    const [small, large] = work as [Record<string, number>, Record<string, number>];
    for (const sized of [small, large]) {
      // A changed root rewrites its chunk (or two) on each tree level, and the root.
      expect(sized.retentionObjects).toBeLessThanOrEqual(8);
      expect(sized.retentionInserted).toBeLessThanOrEqual(8);
      // The roster and correspondence part trees are walked down the changed module's path only:
      // the previous roster is held whole, and each held sibling subtree is one retained hit.
      expect(sized.retainedPublication).toBeLessThanOrEqual(20);
      expect(sized.treeNodesVisited).toBeLessThanOrEqual(24);
      expect(sized.authoredSitePartsVisited).toBeLessThanOrEqual(4);
      expect(sized.reopenRetainedPublication).toBeLessThanOrEqual(sized.retainedPublication! + 2);
      expect(sized.reopenTreeNodesVisited).toBeLessThanOrEqual(sized.treeNodesVisited! + 2);
      expect(sized.reopenPublicationRows).toBeLessThanOrEqual(sized.publicationRows! + 4);
      // Its closure load reads no roster tree; the commit reads the head's down the changed path.
      expect(sized.reopenRosterPartsRead).toBeLessThanOrEqual(4);
      // The next commit reads the head's tree where the first did not, and stops as a warm one
      // does; once both paths are read, a commit reads nothing.
      expect(sized.secondTreeNodesVisited).toBeLessThanOrEqual(24);
      expect(sized.secondAuthoredSitePartsVisited).toBeLessThanOrEqual(4);
      expect(sized.settledObjectsRead).toBe(0);
      expect(sized.walObjectsInserted).toBe(3);
      // The closure check visits the history rows the COMMIT inserts, not the tree; the COMMIT
      // inserts each absent object without reading it first.
      expect(sized.closureRows).toBe(sized.historyObjectsInserted);
      expect(sized.objectSelects).toBe(0);
    }
    expect(large.closureRows).toBeLessThanOrEqual(small.closureRows! + 4);
    // Tree depth grows with the logarithm of the module count.
    expect(large.retainedPublication).toBeLessThanOrEqual(small.retainedPublication! + 2);
    expect(large.treeNodesVisited).toBeLessThanOrEqual(small.treeNodesVisited! + 4);
  }, 120_000);

  it("decodes an uncached entry from the objects it names and holds recovery when one is absent", async () => {
    const value = await prospective(sqliteStore({ sessionId: "history-named-objects" }));
    const signal = new AbortController().signal;
    const h1 = await value.history.commit(value.requestValue, signal);
    if (h1.kind !== "accepted") throw new Error("expected H1");
    const h2 = await value.history.commit(await noChangeSuccessor(value, h1, 167), signal);
    if (h2.kind !== "accepted") throw new Error("expected H2");
    const { transitionObjectId } = value.store.readCurrentSnapshot()!.entry;
    await value.history.close();
    // A fresh store reads the head entry's record, transition and assessment objects, one SELECT
    // each (a serving entry also reads its delivery intent's).
    const store = reopenStore(value.store);
    const { counts } = await counted(async () => store.readCurrentSnapshot());
    expect(counts.get("history.sqlite.history-object-selects")).toBe(3);
    const database = new DatabaseSync(join(historyRoot(store), "history.sqlite"));
    database
      .prepare(
        `DELETE FROM canonical_objects
         WHERE namespace = 'accepted-history-object' AND object_id = ?`,
      )
      .run(transitionObjectId);
    database.close();
    const damaged = createAcceptedProjectHistory({ store: reopenStore(store) });
    expect(await damaged.recover()).toMatchObject({
      kind: "held",
      diagnostics: [
        { code: "KST_HISTORY_INTEGRITY_FAILED", repair: { params: { reason: "missing-closure" } } },
      ],
    });
    await damaged.close();
  }, 30_000);

  it("keeps material and source hashes another head file names when one file changes", async () => {
    // `src/a.ts` and `src/b.ts` share their content, so their leaves name one material id and
    // their files one content id.
    const sharedSource = (version: number) => ({
      revision: 1 as const,
      files: ["a", "b", "c"].map((name) => ({
        path: `src/${name}.ts`,
        kind: "module" as const,
        bytes: new TextEncoder().encode(
          name === "c" ? "export const c = 0;" : `export const x = ${name === "a" ? version : 0};`,
        ),
      })),
    });
    const value = await prospective(undefined, sharedSource(0), assets);
    const opening = await value.history.commit(value.requestValue, new AbortController().signal);
    if (opening.kind !== "accepted") throw new Error("expected opening");
    expect(retainedHeadState(value.history)).toMatchObject({ material: 2, sourceHashes: 3 });
    const commitVersion = versionedCommits(value, false, sharedSource);
    await commitVersion(1);
    expect(retainedHeadState(value.history)).toMatchObject({ material: 3, sourceHashes: 3 });
    // The revert's material is held: `src/b.ts` still names it.
    const { committed, counts } = await commitVersion(0);
    expect(counts.get("history.commit.normalized-material") ?? 0).toBe(0);
    expect(committed.accepted.normalizedProjectRevisionId).toBe(
      opening.accepted.normalizedProjectRevisionId,
    );
    expect(counts.get("history.source-hash-recomputed") ?? 0).toBe(0);
    expect(retainedHeadState(value.history)).toMatchObject({ material: 2, sourceHashes: 3 });
  }, 30_000);

  it("keeps material two stylesheets of equal content share when one changes", async () => {
    const styled = (version: number) => ({
      revision: 1 as const,
      files: [
        {
          path: "src/a.ts",
          kind: "module" as const,
          bytes: new TextEncoder().encode("export const a = 0;"),
        },
        ...["one", "two"].map((name) => ({
          path: `src/${name}.css`,
          kind: "stylesheet" as const,
          bytes: new TextEncoder().encode(
            `.x{color:${name === "one" && version === 1 ? "blue" : "red"}}`,
          ),
        })),
      ],
    });
    const value = await prospective(undefined, styled(0), assets);
    const opening = await value.history.commit(value.requestValue, new AbortController().signal);
    if (opening.kind !== "accepted") throw new Error("expected opening");
    expect(retainedHeadState(value.history)).toMatchObject({ material: 2, sourceHashes: 3 });
    const commitVersion = versionedCommits(value, false, styled);
    await commitVersion(1);
    expect(retainedHeadState(value.history)).toMatchObject({ material: 3, sourceHashes: 3 });
    // The revert's stylesheet material is held: `src/two.css` still names it.
    const { committed } = await commitVersion(0);
    expect(committed.accepted.normalizedProjectRevisionId).toBe(
      opening.accepted.normalizedProjectRevisionId,
    );
    expect(retainedHeadState(value.history)).toMatchObject({ material: 2, sourceHashes: 3 });
  }, 30_000);

  it("installs a moved file: its content keeps its material and hash under the new path", async () => {
    const moved = (version: number) => ({
      revision: 1 as const,
      files: [version === 1 ? "d" : "b", "a", "c"].sort().map((name) => ({
        path: `src/${name}.ts`,
        kind: "module" as const,
        bytes: new TextEncoder().encode(
          name === "d" || name === "b" ? "export const x = 0;" : `export const ${name} = 0;`,
        ),
      })),
    });
    const value = await prospective(undefined, moved(0), assets);
    const opening = await value.history.commit(value.requestValue, new AbortController().signal);
    if (opening.kind !== "accepted") throw new Error("expected opening");
    const steady = retainedHeadState(value.history);
    const commitVersion = versionedCommits(value, false, moved);
    // `src/b.ts` moves to `src/d.ts`: the delta removes one path and adds the other.
    const { committed, counts } = await commitVersion(1);
    expect(counts.get("history.source-hash-recomputed") ?? 0).toBe(0);
    expect(retainedHeadState(value.history)).toEqual(steady);
    const hashes = (value.history as unknown as { headSourceHashes: Map<string, unknown> })
      .headSourceHashes;
    expect([...hashes.keys()].sort()).toEqual(["src/a.ts", "src/c.ts", "src/d.ts"]);
    const read = await value.history.readSourcePaths(committed.accepted, ["src/d.ts"]);
    if (read.kind !== "loaded") throw new Error(JSON.stringify(read));
    expect(read.files.map((file) => file.contentHash)).toEqual([
      await sourceContentHash(new TextEncoder().encode("export const x = 0;")),
    ]);
    // Moving it back reuses the material the head still holds.
    await commitVersion(0);
    expect(retainedHeadState(value.history)).toEqual(steady);
  }, 30_000);

  it("keeps the head's state when another revision loads between commits", async () => {
    const value = await prospective(undefined, versionedSource(0), assets);
    const opening = await value.history.commit(value.requestValue, new AbortController().signal);
    if (opening.kind !== "accepted") throw new Error("expected opening");
    const commitVersion = versionedCommits(value);
    await commitVersion(1);
    const steady = retainedHeadState(value.history);
    const steadyVisits = (await commitVersion(2)).counts.get("history.commit.install-visits");
    expect(retainedHeadState(value.history)).toEqual(steady);
    const loaded = await value.history.loadAcceptedRevision(opening.accepted);
    if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
    expect(retainedHeadState(value.history)).toEqual(steady);
    const { counts } = await commitVersion(3);
    expect(counts.get("history.commit.install-visits")).toBe(steadyVisits);
    expect(retainedHeadState(value.history)).toEqual(steady);
  }, 30_000);

  it("installs the same state after a restart as without one", async () => {
    const run = async (restart: boolean) => {
      const value = await prospective(undefined, versionedSource(0), assets);
      const opening = await value.history.commit(value.requestValue, new AbortController().signal);
      if (opening.kind !== "accepted") throw new Error("expected opening");
      let current = value;
      if (restart) {
        await value.history.close();
        const history = createAcceptedProjectHistory({ store: reopenStore(value.store) });
        expect(await history.recover()).toMatchObject({ kind: "recovered" });
        current = { ...value, history };
      }
      const commitVersion = versionedCommits(current);
      const rows = [];
      for (const next of [1, 2, 3]) {
        const { counts } = await commitVersion(next);
        rows.push({
          visits: counts.get("history.commit.install-visits"),
          sizes: retainedHeadState(current.history),
        });
      }
      return rows;
    };
    expect(await run(true)).toEqual(await run(false));
  }, 30_000);

  it("keeps only the accepted head's normalized and source-hash state across successors", async () => {
    const value = await prospective(undefined, versionedSource(0), assets);
    const opening = await value.history.commit(value.requestValue, new AbortController().signal);
    if (opening.kind !== "accepted") throw new Error("expected opening");
    const commitVersion = versionedCommits(value);
    const sizes = () => retainedHeadState(value.history);

    const first = await commitVersion(1);
    const steady = sizes();
    expect(steady).toMatchObject({ material: 3, revisionRoots: 1, sourceHashes: 3 });
    const steadyWork = (await commitVersion(2)).counts;
    for (let next = 3; next <= 12; next += 1) {
      const { committed, counts } = await commitVersion(next);
      // The head's maps hold exactly the head's tree, which its retained material reads.
      const retained = await value.history.loadAcceptedRevision(committed.accepted);
      if (retained.kind !== "loaded") throw new Error(JSON.stringify(retained));
      expect(sizes().nodes).toBe(retained.material.normalized.nodes.length);
      // Each commit decodes and checks only what it changed, as the second one did. (Its
      // publication rows vary by a retention chunk or two: chunk ends follow the content.)
      for (const name of [
        "history.commit.normalized-node-decodes",
        "history.commit.normalized-branch-checks",
      ])
        expect(counts.get(name)).toBe(steadyWork.get(name));
      expect(sizes()).toEqual(steady);
    }
    // Content whose normalized state was dropped returns under its original identities.
    const reverted = await commitVersion(0);
    expect(reverted.committed.accepted.normalizedProjectRevisionId).toBe(
      opening.accepted.normalizedProjectRevisionId,
    );
    expect(sizes()).toEqual(steady);
    const loaded = await value.history.loadAcceptedRevision(reverted.committed.accepted);
    if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
    expect(loaded.material.normalized.revision).toEqual(value.normalized);
    // A dropped source hash is computed again from the retained bytes.
    const read = await value.history.readSourcePaths(first.committed.accepted, ["src/a.ts"]);
    if (read.kind !== "loaded") throw new Error(JSON.stringify(read));
    expect(read.files.map((file) => file.contentHash)).toEqual([
      await sourceContentHash(versionedSource(1).files[0]!.bytes),
    ]);
    // So is one an acknowledgement of an older revision names.
    const acknowledgedSources = await Promise.all(
      versionedSource(1).files.map(async (file) => ({
        canonicalPath: file.path,
        contentHash: await sourceContentHash(file.bytes),
        blobRef: `blob:${file.path}`,
      })),
    );
    const acknowledgement = canonicalProjectContentAcknowledgement({
      revision: 2,
      attachmentId: "older-head",
      workspace: {
        attachmentId: "older-head",
        bindingIncarnation: 0,
        generation: 1,
        contentId: savedWorkspaceContentIdV2(
          acknowledgedSources.map(({ canonicalPath, contentHash }) => ({
            canonicalPath,
            contentHash,
          })),
          [],
        ),
      },
      head: first.committed.accepted.head,
      sources: acknowledgedSources,
      assets: [],
      observationProof: { adapter: "test", cursor: "older-head" },
    });
    const { value: basis, counts } = await counted(() =>
      value.history.loadNativeAcceptedBasis({
        accepted: {
          acceptedRevisionId: reverted.committed.accepted.acceptedRevisionId,
          acceptedRecordId: reverted.committed.accepted.acceptedRecordId,
        },
        acknowledgement,
      }),
    );
    expect(basis, JSON.stringify(basis)).toMatchObject({
      kind: "loaded",
      value: {
        acceptedRevision: { acceptedRecordId: reverted.committed.accepted.acceptedRecordId },
      },
    });
    expect(counts.get("history.source-hash-recomputed")).toBe(1);
  }, 30_000);

  it("keeps the head's state across commits and after a failed COMMIT", async () => {
    const store = sqliteStore();
    let failNext = false;
    const value = await prospective(store, versionedSource(0), assets);
    interceptCommits(store, (input, commit) => {
      if (failNext) {
        failNext = false;
        throw new Error("injected COMMIT failure");
      }
      return commit(input);
    });
    const opening = await value.history.commit(value.requestValue, new AbortController().signal);
    if (opening.kind !== "accepted") throw new Error("expected opening");
    const commitVersion = versionedCommits(value);
    const sizes = () => retainedHeadState(value.history);
    await commitVersion(1);
    await commitVersion(2);
    const steady = sizes();
    expect(steady).toMatchObject({ material: 3, revisionRoots: 1 });
    const n2 = await commitVersion(3);
    expect(sizes()).toEqual(steady);
    // A failed COMMIT installs nothing; the next commit builds on the same head.
    failNext = true;
    await expect(commitVersion(4)).rejects.toThrow(/"kind":"held"/u);
    expect(value.history.accepted()).toEqual(n2.committed.accepted);
    const after = await commitVersion(5);
    expect(after.committed.kind).toBe("accepted");
    expect(after.committed.accepted.head.seq).toBe(n2.committed.accepted.head.seq + 1);
    expect(sizes()).toEqual(steady);
  }, 30_000);

  it("reuses correspondence parts without project-sized publication work and reloads their exact rows", async () => {
    const work = [] as { rows: number; compares: number }[];
    for (const moduleCount of [16, 32]) {
      const files = {
        revision: 1 as const,
        files: Array.from({ length: moduleCount }, (_, index) => ({
          path: `src/module${index}.ts`,
          kind: "module" as const,
          bytes: new TextEncoder().encode(`export const value${index} = ${index};`),
        })),
      };
      const store = sqliteStore();
      const commits: SqliteAcceptedHistoryCommitInput[] = [];
      const value = await prospective(store, files, assets);
      interceptCommits(store, (input, commit) => {
        commits.push(input);
        return commit(input);
      });
      const signal = new AbortController().signal;
      const opening = await value.history.commit(value.requestValue, signal);
      if (opening.kind !== "accepted") throw new Error("expected opening");
      const firstCandidate = await noChangeSuccessor(value, opening, 242);
      const first = await value.history.commit(firstCandidate, signal);
      if (first.kind !== "accepted" || firstCandidate.authoredSites.kind !== "successor") {
        throw new Error("expected first successor");
      }
      const firstParts = firstCandidate.authoredSites.correspondence.parts;
      expect(firstParts.length).toBeGreaterThanOrEqual(moduleCount);
      expect(
        commits[1]!.objects.filter((object) => object.namespace === "project-correspondence-part"),
      ).toHaveLength(firstParts.length);
      const candidate = await noChangeSuccessor(value, first, 243);
      if (candidate.authoredSites.kind !== "successor") throw new Error("expected successor sites");
      for (const [index, part] of candidate.authoredSites.correspondence.parts.entries()) {
        expect(part).toBe(firstParts[index]);
      }
      correspondencePartEncodeProbe.ids.length = 0;
      const { value: accepted, counts } = await counted(() =>
        value.history.commit(candidate, signal),
      );
      if (accepted.kind !== "accepted") throw new Error(JSON.stringify(accepted));
      expect(correspondencePartEncodeProbe.ids).toEqual([]);
      expect(
        commits[2]!.objects.filter((object) => object.namespace === "project-correspondence-part"),
      ).toEqual([]);
      work.push({
        rows: counts.get("history.commit.publication-rows")!,
        compares: counts.get("history.sqlite.durable-byte-compares") ?? 0,
      });
      // The writer's material hands over the accepted index (without the matcher's rows) and
      // parts; reading them decodes nothing.
      const { value: written, counts: writtenCounts } = await counted(() =>
        value.history.loadAcceptedRevision(accepted.accepted),
      );
      if (written.kind !== "loaded") throw new Error(JSON.stringify(written));
      expect(written.material.correspondence?.index.correspondenceId).toBe(
        accepted.accepted.authoredSites.correspondenceId,
      );
      expect(written.material.correspondence?.index).not.toHaveProperty("parts");
      expect(written.material.correspondence?.parts).toBe(
        candidate.authoredSites.correspondence.parts,
      );
      expect(writtenCounts.get("program.correspondence-index-decode.bytes") ?? 0).toBe(0);
      expect(writtenCounts.get("program.correspondence-part-decode.bytes") ?? 0).toBe(0);
      await value.history.close();
      const reopened = createAcceptedProjectHistory({
        store: reopenStore(store),
        verifyLoadedMaterial: true,
      });
      expect(await reopened.recover()).toMatchObject({
        kind: "recovered",
        accepted: accepted.accepted,
      });
      for (const [revision, expected] of [
        [first.accepted, firstCandidate],
        [accepted.accepted, candidate],
      ] as const) {
        const loaded = await reopened.loadAcceptedRevision(revision);
        if (loaded.kind !== "loaded" || expected.authoredSites.kind !== "successor") {
          throw new Error(JSON.stringify(loaded));
        }
        const { index, parts } = loaded.material.correspondence!;
        expect(index.correspondenceId).toBe(revision.authoredSites.correspondenceId);
        expect(parts.map((part) => part.partId).sort()).toEqual(
          index.entries.map((part) => part.partId).sort(),
        );
        const partBytes = new Map(
          parts.map((part) => [part.partId, encodeProjectCorrespondencePartV1(part)]),
        );
        expect(readProjectCorrespondenceRowsV1(index, (id) => partBytes.get(id))).toEqual(
          expected.authoredSites.correspondence.parts.flatMap((part) => part.rows),
        );
      }
      await reopened.close();
      // A restart load decodes the index and each part exactly once and hands the values over.
      const restarted = createAcceptedProjectHistory({ store: reopenStore(store) });
      await restarted.recover();
      const { value: reloaded, counts: reloadCounts } = await counted(() =>
        restarted.loadAcceptedRevision(accepted.accepted),
      );
      if (reloaded.kind !== "loaded") throw new Error(JSON.stringify(reloaded));
      const handed = reloaded.material.correspondence!;
      expect(reloadCounts.get("program.correspondence-index-decode.bytes")).toBe(
        encodeAcceptedProjectCorrespondence(handed.index).byteLength,
      );
      expect(reloadCounts.get("program.correspondence-part-decode.bytes")).toBe(
        handed.parts.reduce(
          (sum, part) => sum + encodeProjectCorrespondencePartV1(part).byteLength,
          0,
        ),
      );
      expect(handed.index.correspondenceId).toBe(accepted.accepted.authoredSites.correspondenceId);
      expect(
        readProjectCorrespondencePartRowsV1(handed.index, (id) =>
          handed.parts.find((part) => part.partId === id),
        ),
      ).toEqual(candidate.authoredSites.correspondence.parts.flatMap((part) => part.rows));
      await restarted.close();
    }
    expect(work[0]!.rows).toBeGreaterThan(0);
    // The parts the predecessor committed are neither staged nor compared again.
    expect(work[0]!.compares).toBe(0);
    expect(work[1]!.compares).toBe(0);
    // Doubling the project adds at most a retention chunk per tree layer, never a row per module.
    expect(work[1]!.rows - work[0]!.rows).toBeLessThan(16);
  }, 30_000);

  it("restages retained correspondence parts after their COMMIT fails", async () => {
    const files = {
      revision: 1 as const,
      files: [
        {
          path: "src/a.ts",
          kind: "module" as const,
          bytes: new TextEncoder().encode("export const a = 1;"),
        },
      ],
    };
    const store = sqliteStore();
    const attempts: SqliteAcceptedHistoryCommitInput[] = [];
    let failNext = false;
    const value = await prospective(store, files, assets);
    interceptCommits(store, (input, commit) => {
      attempts.push(input);
      if (failNext) {
        failNext = false;
        throw new Error("injected correspondence persistence failure");
      }
      return commit(input);
    });
    const signal = new AbortController().signal;
    const opening = await value.history.commit(value.requestValue, signal);
    if (opening.kind !== "accepted") throw new Error("expected opening");
    const candidate = await noChangeSuccessor(value, opening, 244);
    failNext = true;
    expect(await value.history.commit(candidate, signal)).toMatchObject({ kind: "held" });
    expect(value.history.accepted()).toEqual(opening.accepted);
    const attemptedParts = attempts[1]!.objects.filter(
      (object) => object.namespace === "project-correspondence-part",
    );
    expect(attemptedParts.length).toBeGreaterThan(0);
    correspondencePartEncodeProbe.ids.length = 0;
    const retried = await value.history.commit(candidate, signal);
    if (retried.kind !== "accepted") throw new Error(JSON.stringify(retried));
    expect(correspondencePartEncodeProbe.ids).toEqual([]);
    expect(
      attempts[2]!.objects.filter((object) => object.namespace === "project-correspondence-part"),
    ).toEqual(attemptedParts);
    for (const part of attemptedParts) {
      expect(
        store.readVerifiedObject({
          namespace: part.namespace,
          objectId: part.objectId,
          codec: part.codec,
        }),
      ).toMatchObject({ kind: "durable-object" });
    }
    await value.history.close();
    const reopened = createAcceptedProjectHistory({
      store: reopenStore(store),
      verifyLoadedMaterial: true,
    });
    expect(await reopened.loadAcceptedRevision(retried.accepted)).toMatchObject({ kind: "loaded" });
    await reopened.close();
  });

  it("commits a normalized-tree successor right after restart without loading the head first", async () => {
    // Reads of stored objects inside the commit transaction, where unchanged cold ids are compared.
    let transactionReads = 0;
    const { restarted, candidate } = await restartedSuccessor(undefined, (store) => {
      interceptCommits(store, (input, commit) => {
        const start = store.workSnapshot().objectsRead;
        const snapshot = commit(input);
        transactionReads += store.workSnapshot().objectsRead - start;
        return snapshot;
      });
      return createAcceptedProjectHistory({ store });
    });
    const { value, counts } = await counted(() =>
      restarted.commit(candidate, new AbortController().signal),
    );
    expect(value).toMatchObject({ kind: "accepted" });
    // No durable copy the restart already stored is staged again: the previous roster is held by
    // its durable id, and the read of its reference row found the stored copy under its codec and
    // length, so nothing is decoded and the transaction writes only new objects and reads nothing
    // back to compare.
    const installed = counts.get("history.commit.durable-objects");
    expect(installed).toBeGreaterThan(0);
    expect(counts.get("history.sqlite.durable-byte-compares")).toBeUndefined();
    expect(counts.get("history.committed-ids.durable.read-back")).toBeUndefined();
    expect(transactionReads).toBe(0);
    expect(
      [...counts].filter(([name]) => name.startsWith("history.sqlite.durable-verifies.")),
    ).toEqual([]);
  }, 30_000);

  it("finds the head's roster subtrees by durable id in the first commit after restart", async () => {
    const signal = new AbortController().signal;
    /** The stored objects and entries, in a stable order. */
    const storedRows = (store: SqliteAcceptedHistoryStore) => {
      const database = new DatabaseSync(join(historyRoot(store), "history.sqlite"), {
        readOnly: true,
      });
      try {
        return {
          objects: database
            .prepare(
              "SELECT namespace, object_id, codec, bytes FROM canonical_objects ORDER BY namespace, object_id",
            )
            .all(),
          entries: database.prepare("SELECT * FROM accepted_entries ORDER BY sequence").all(),
        };
      } finally {
        database.close();
      }
    };
    // The same opening and two successors, committed by a history that restarts after the opening
    // and by one that does not. Every successor changes `src/a.ts` only, so its roster shares the
    // parts of `src/b.ts` and `src/c.ts` with its predecessor's.
    const run = async (restart: boolean) => {
      const store = sqliteStore({ sessionId: "shared-roster-parts" });
      let value = await prospective(store, versionedSource(0), assets);
      if ((await value.history.commit(value.requestValue, signal)).kind !== "accepted")
        throw new Error("expected opening");
      if (restart) {
        await value.history.close();
        const restartedStore = reopenStore(store);
        // A bound of one id drops what the first successor wrote before the second looks it up.
        const restarted = createAcceptedProjectHistory({
          store: restartedStore,
          committedIdLimit: 1,
        });
        expect((await restarted.recover()).kind).toBe("recovered");
        value = { ...value, store: restartedStore, history: restarted };
      }
      const commitVersion = versionedCommits(value, true);
      const first = await commitVersion(1);
      const second = await commitVersion(2);
      return { first: first.counts, second: second.counts, rows: storedRows(value.store) };
    };
    const warm = await run(false);
    const restarted = await run(true);
    // The restarted history never added the carriers. Its first commit finds the shared subtrees
    // and the previous roster by the durable ids the head's closure load indexed, as many as the
    // warm commit finds by carrier, and stages the same rows; the reads that found them checked
    // each stored copy's codec and length, so none is read back.
    const retained = "history.commit.retained-publication-objects";
    expect(restarted.first.get(retained)).toBe(warm.first.get(retained));
    expect(restarted.first.get("history.commit.publication-rows")).toBe(
      warm.first.get("history.commit.publication-rows"),
    );
    expect(restarted.first.get("history.committed-ids.durable.read-back")).toBeUndefined();
    // Past the bound of one id, a retained object still proves its stored copy by a read-back.
    expect(restarted.second.get(retained)).toBe(warm.second.get(retained));
    expect(restarted.second.get("history.committed-ids.durable.read-back")).toBeGreaterThan(0);
    // Both histories store the same objects and entries, byte for byte.
    expect(restarted.rows.objects.length).toBeGreaterThan(0);
    expect(restarted.rows).toEqual(warm.rows);
  }, 30_000);

  it("holds a commit whose durable object differs from the resident verified copy of its id", async () => {
    const store = sqliteStore();
    const value = await prospective(store);
    vi.spyOn(store, "compareResidentDurableObject").mockReturnValueOnce("different");
    try {
      expect(
        await value.history.commit(value.requestValue, new AbortController().signal),
      ).toMatchObject({
        kind: "held",
        diagnostics: [
          {
            code: "KST_HISTORY_INTEGRITY_FAILED",
            repair: { params: { reason: "divergent-closure" } },
          },
        ],
      });
    } finally {
      vi.restoreAllMocks();
    }
    expect(value.history.accepted()).toBeNull();
    expect(store.readCurrentSnapshot()).toBeNull();
  });

  it("accepts and persists a retry after the first COMMIT following restart fails", async () => {
    let fail = true;
    const { restarted, candidate } = await restartedSuccessor(undefined, (store) => {
      interceptCommits(store, (input, commit) => {
        if (fail) {
          fail = false;
          throw new Error("injected COMMIT failure");
        }
        return commit(input);
      });
      return createAcceptedProjectHistory({ store });
    });
    const signal = new AbortController().signal;
    expect(await restarted.commit(candidate, signal)).toMatchObject({ kind: "held" });
    const retried = await restarted.commit(candidate, signal);
    if (retried.kind !== "accepted") throw new Error(JSON.stringify(retried));
    expect(restarted.accepted()).toEqual(retried.accepted);
  }, 30_000);

  it("refuses a corrupt durable body at its first verified read and at every commit after that refusal", async () => {
    // The restart load trusts stored ids, so the damaged roster is refused where it is decoded.
    for (const readFirst of [true, false]) {
      let rosterIds: string[] = [];
      const { restarted, candidate } = await restartedSuccessor((database) => {
        const rows = database
          .prepare(
            `SELECT object_id, bytes FROM canonical_objects WHERE namespace = 'authored-site-roster'`,
          )
          .all() as { object_id: string; bytes: Uint8Array }[];
        expect(rows.length).toBeGreaterThan(0);
        rosterIds = rows.map((row) => row.object_id);
        for (const row of rows) {
          const bytes = Uint8Array.from(row.bytes);
          bytes[bytes.length - 1] ^= 1;
          database
            .prepare(
              `UPDATE canonical_objects SET bytes = ?
             WHERE namespace = 'authored-site-roster' AND object_id = ?`,
            )
            .run(bytes, row.object_id);
        }
      });
      const committed = () => restarted.commit(candidate, new AbortController().signal);
      if (!readFirst) {
        // The commit finds the previous roster by its durable id. Reading its reference row
        // checked the stored copy's codec and length, which counts as verified: the commit
        // neither reads the body back nor decodes it. A length change refuses at that read.
        expect(await committed()).toMatchObject({ kind: "accepted" });
        continue;
      }
      expect(await restarted.loadAuthoredSiteRoster(rosterIds[0]!)).toMatchObject({
        kind: "held",
        diagnostics: [
          {
            code: "KST_HISTORY_INTEGRITY_FAILED",
            repair: { params: { reason: "corrupt-closure" } },
          },
        ],
      });
      // A row a read refused is no longer verified: the commit reads it back and refuses it.
      expect(await committed()).toMatchObject({
        kind: "held",
        diagnostics: [
          {
            code: "KST_HISTORY_INTEGRITY_FAILED",
            repair: { params: { reason: "corrupt-closure" } },
          },
        ],
      });
    }
  }, 30_000);

  it("refuses corrupted uncached accepted material after reopen", async () => {
    const files = {
      revision: 1 as const,
      files: [
        {
          path: "src/a.ts",
          kind: "module" as const,
          bytes: new TextEncoder().encode("export const a = 1"),
        },
      ],
    };
    const value = await prospective(undefined, files);
    const accepted = await value.history.commit(value.requestValue, new AbortController().signal);
    if (accepted.kind !== "accepted") throw new Error("expected opening");
    const root = historyRoot(value.store);
    await value.history.close();
    historyStores.delete(value.store);

    // Normalized material is stored as an artifact piece (an offline opening has no other).
    const database = new DatabaseSync(join(root, "history.sqlite"));
    const selected = database
      .prepare(`SELECT object_id FROM canonical_objects WHERE namespace = 'artifact-piece'`)
      .get() as { object_id: string } | undefined;
    if (selected === undefined) throw new Error("expected normalized material");
    database
      .prepare(
        `UPDATE canonical_objects SET bytes = ?
       WHERE namespace = 'artifact-piece' AND object_id = ?`,
      )
      .run(Uint8Array.of(255), selected.object_id);
    database.close();

    const store = SqliteAcceptedHistoryStore.open(root);
    historyStores.add(store);
    historyStoreRoots.set(store, root);
    const reopened = createAcceptedProjectHistory({ store });
    // Recovery does not verify the head closure; loading it does.
    expect(await reopened.recover()).toMatchObject({ kind: "recovered" });
    expect(
      await reopened.loadAcceptedRevision({
        acceptedRevisionId: accepted.accepted.acceptedRevisionId,
        acceptedRecordId: accepted.accepted.acceptedRecordId,
      }),
    ).toMatchObject({
      kind: "held",
      diagnostics: [{ code: "KST_HISTORY_INTEGRITY_FAILED" }],
    });
  });
});
