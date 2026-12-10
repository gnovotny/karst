import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  buildNormalizedProjectTreeV2,
  derivedProjectManifestV2,
  normalizeProjectModulesSync,
  normalizedProjectRevisionV2,
  normalizedProjectRootIdV2,
} from "@karst/nf-transform";
import { authoredSiteRoster, type CompleteCanonicalProjectSourceV1 } from "@karst/atlas";

import { deriveAuthenticatedAuthoredSiteRoster } from "../src/authored-site-occurrences.js";
import {
  createAcceptedProjectHistory,
  type NativeAcceptedProjectHistory,
  type NormalizedProjectPublicationV2,
  type ProspectiveAcceptedProjectV2,
} from "../src/accepted-project-history/history.js";
import {
  indexedNormalizedTreeResolverV1,
  registerNormalizedPublicationTreeV1,
} from "../src/normalized-project-tree.js";
import {
  ownedSqliteAcceptedHistoryObjectValue,
  SqliteAcceptedHistoryStore,
  type SqliteAcceptedHistoryCommitInput,
} from "../src/accepted-project-history/sqlite-store.js";
import type { AcceptedHistoryObjectV1 } from "../src/accepted-project-history/objects.js";

/** Reads the history objects `commit` supplies, as decoding its entry names them. */
export function suppliedHistoryObjects(
  commit: SqliteAcceptedHistoryCommitInput,
): (objectId: string) => AcceptedHistoryObjectV1 {
  const objects = new Map<string, AcceptedHistoryObjectV1>();
  for (const carrier of commit.objects) {
    const object = ownedSqliteAcceptedHistoryObjectValue(carrier);
    if (object !== undefined) objects.set(object.objectId, object);
  }
  return (objectId) => {
    const object = objects.get(objectId);
    if (object === undefined) throw new Error(`commit supplies no object ${objectId}`);
    return object;
  };
}
import {
  acceptedAdmissionProofV3,
  admissionAssessmentV2,
  derivationAuthorityV1,
  preparedRevisionV3,
  prospectiveAcceptedOccurrenceRequestV2,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import type {
  DerivationAuthorityKindV1,
  DerivationAuthorityV1,
} from "../src/project-revision-values.js";
import { mintVerifiedAcceptedAuthoredSiteAttemptV1 } from "../src/accepted-authored-site-attempt.js";
import {
  savedProjectAssetV1,
  type CompleteCanonicalProjectAssetsV1,
} from "../src/project-preparation-foundation.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const EMPTY_SOURCE: CompleteCanonicalProjectSourceV1 = Object.freeze({
  revision: 1,
  files: Object.freeze([]),
});
const EMPTY_ASSETS: CompleteCanonicalProjectAssetsV1 = Object.freeze({
  revision: 1,
  assets: Object.freeze([]),
});
function id(value: number): `b3:${string}` {
  return `b3:${value.toString(16).padStart(2, "0").repeat(16)}`;
}

function derivationContext() {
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

/**
 * `value` registered from its arrays, as an issuer (the preparer, a history load) registers the
 * publications it builds; history refuses an unregistered one. Returns `value`.
 */
export function registeredNormalizedPublication<T extends NormalizedProjectPublicationV2>(
  value: T,
): T {
  const { revision, nodes } = value;
  const material = new Map<string, NormalizedProjectPublicationV2["material"][number]>(
    value.material.map((item) => [item.id, item]),
  );
  return registerNormalizedPublicationTreeV1(value, {
    root:
      revision.root === null
        ? null
        : (nodes.find((node) => normalizedProjectRootIdV2(node) === revision.root) ?? null),
    resolve: indexedNormalizedTreeResolverV1(nodes),
    material: (kind, id) => {
      const item = material.get(id);
      return item?.kind === kind ? item : undefined;
    },
  });
}

/** No authored files; each project asset is one normalized leaf. */
function emptyNormalized(assets: CompleteCanonicalProjectAssetsV1) {
  const normalizedModules = normalizeProjectModulesSync([], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const assetLeaves = assets.assets.map((asset) => {
    const saved = savedProjectAssetV1(asset.path, asset.bytes);
    return {
      kind: "asset" as const,
      path: saved.path,
      contentId: saved.contentId,
      byteLength: saved.byteLength,
      mimeType: saved.mimeType,
    };
  });
  const tree = buildNormalizedProjectTreeV2(assetLeaves);
  const normalized = normalizedProjectRevisionV2({
    revision: 2,
    normalizationRevision: "nf/2",
    identityCodecRevision: "normalized-project-persistent/3",
    leafCount: normalizedModules.files.length + assetLeaves.length,
    root: tree.root === null ? null : normalizedProjectRootIdV2(tree.root),
  });
  return Object.freeze({
    normalized,
    manifest: derivedProjectManifestV2(normalized),
    nodes: tree.nodes,
  });
}

function openingRequest(
  normalizedProjectRevisionId: `npr2_b3:${string}`,
  source: CompleteCanonicalProjectSourceV1,
  assets: CompleteCanonicalProjectAssetsV1,
) {
  return prospectiveAcceptedOccurrenceRequestV2({
    revision: 2,
    kind: "opening",
    source,
    assets,
    normalizedProjectRevisionId,
    headProjectId: normalizedProjectRevisionId,
  });
}

function acceptedProject(
  occurrenceRequest: ReturnType<typeof openingRequest>,
  occurrence: Extract<
    Awaited<ReturnType<NativeAcceptedProjectHistory["projectOccurrence"]>>,
    { readonly kind: "projected" }
  >,
  normalized: ReturnType<typeof emptyNormalized>,
): ProspectiveAcceptedProjectV2 {
  const context = derivationContext();
  const nextRoster = deriveAuthenticatedAuthoredSiteRoster(
    { files: [] },
    occurrence.occurrence.head,
  );
  // Keep the roster factory in the fixture support module. This assertion also
  // prevents a future empty-project shortcut from bypassing the authenticated
  // canonical roster path.
  if (
    nextRoster.rosterId !==
    authoredSiteRoster({
      revision: 1,
      head: occurrence.occurrence.head,
      rows: [],
    }).rosterId
  ) {
    throw new TypeError("empty fixture roster is not canonical");
  }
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
    ].map((key, index) => [key, id(70 + index)]),
  );
  const prepared = preparedRevisionV3({
    revision: 3,
    admissionConfiguration: context.admissionConfiguration,
    derivationContextId: context.id,
    input: { kind: "opening" },
    occurrenceRequest,
    normalizedProject: normalized.normalized,
    derivedManifest: normalized.manifest,
    correspondence: { kind: "opening" },
    semanticFacts: facts as never,
  });
  const assessment = admissionAssessmentV2({
    revision: 2,
    preparedId: prepared.preparedId,
    occurrence: occurrence.occurrence,
    policy: { revision: 1, gateRuleEpoch: "gate/1", policyContextId: id(90) },
    outcome: "allow",
    diagnostics: [],
  } as never);
  if (assessment.outcome !== "allow") throw new TypeError("fixture assessment refused");
  const admission = acceptedAdmissionProofV3({
    revision: 3,
    preparedRevisionId: prepared.preparedId,
    assessment: {
      kind: "admission-assessment",
      admissionAssessmentId: assessment.assessmentId,
    },
  });
  const authoredSites = { kind: "opening" as const, roster: nextRoster };
  const authoredSiteAttempt = mintVerifiedAcceptedAuthoredSiteAttemptV1(
    prepared,
    occurrence.occurrence,
    authoredSites,
    { rosterId: nextRoster.rosterId },
  );
  return {
    occurrenceRequest,
    occurrence: occurrence.occurrence,
    prepared,
    normalized: registeredNormalizedPublication({
      revision: normalized.normalized,
      manifest: normalized.manifest,
      nodes: normalized.nodes,
      material: [],
    }),
    assessment,
    admission,
    artifactAuthority: { clientArtifactAuthorityId: id(98), serverArtifactAuthorityId: id(99) },
    authoredSiteAttempt,
    sidecars: [],
    origin: "agent",
  };
}

/** Generate the exact first acceptance commit used at the installed bundle boundary. */
export function createDeterministicEmptyAcceptedHistoryCommit(): Promise<SqliteAcceptedHistoryCommitInput> {
  return createDeterministicAcceptedHistoryCommit(EMPTY_SOURCE);
}

/**
 * The same opening commit over a source with no authored files, such as dependency files only,
 * and optional project assets.
 */
export async function createDeterministicAcceptedHistoryCommit(
  source: CompleteCanonicalProjectSourceV1,
  assets: CompleteCanonicalProjectAssetsV1 = EMPTY_ASSETS,
): Promise<SqliteAcceptedHistoryCommitInput> {
  if (source.files.length !== 0)
    throw new TypeError("fixture opening normalizes no authored files");
  const parent = mkdtempSync(join(tmpdir(), "karst-sqlite-acceptance-fixture-"));
  const root = join(parent, "history");
  const store = SqliteAcceptedHistoryStore.create(root, {
    sessionId: "history-v2",
    walEpoch: "epoch",
    mode: "offline",
  });
  let captured: SqliteAcceptedHistoryCommitInput | undefined;
  const commitAcceptance = store.commitAcceptance.bind(store);
  store.commitAcceptance = (commit, issued) => {
    if (captured !== undefined) throw new TypeError("fixture captured more than one commit");
    captured = commit;
    return commitAcceptance(commit, issued);
  };
  const history = createAcceptedProjectHistory({ store });
  try {
    const normalized = emptyNormalized(assets);
    const request = openingRequest(
      normalized.normalized.normalizedProjectRevisionId,
      source,
      assets,
    );
    const projected = await history.projectOccurrence(request, new AbortController().signal);
    if (projected.kind !== "projected")
      throw new TypeError("fixture opening occurrence was not projected");
    const value = acceptedProject(request, projected, normalized);
    const accepted = await history.commit(value, new AbortController().signal);
    if (accepted.kind !== "accepted" || captured === undefined) {
      throw new TypeError(`fixture acceptance failed: ${accepted.kind}`);
    }
    const snapshot = store.readCurrentSnapshot();
    if (snapshot === null) throw new TypeError("fixture commit was not accepted by SQLite");
    if (
      snapshot === null ||
      snapshot.entry.acceptedRevision.acceptedRecordId !== accepted.accepted.acceptedRecordId
    ) {
      throw new TypeError("fixture snapshot does not bind accepted record");
    }
    return captured;
  } finally {
    await history.close();
    store.close();
    rmSync(parent, { recursive: true, force: true });
  }
}
