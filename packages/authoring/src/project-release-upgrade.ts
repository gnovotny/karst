import { hashCanonicalId } from "@karst/crypto";
import {
  admitCanonicalProjectSourceDelta,
  isProjectDependencyPath,
  projectSourceContentId,
  type CompleteCanonicalProjectSourceV1,
} from "@karst/atlas";
import { factAuthoredSiteRosterV1 } from "./authored-site-occurrences.js";
import { prospectiveAcceptedOccurrenceRequestV2 } from "./project-revision-codecs.js";
import type { CompleteCanonicalProjectAssetsV1 } from "./project-preparation-foundation.js";
import type { ProjectSnapshotV3, ResolvedDerivationContextV1 } from "./project-revision-values.js";
import type { PendingRevisionMetadataV1, RestoreProvenanceV1 } from "./project-history-metadata.js";
import {
  agentPositionedColdDiagnosticsV1,
  declarationCorrespondenceEvidenceV1,
  deriveColdProjectAssetDeltaV1,
  deriveColdProjectFacts,
  mergeColdDerivationWork,
  prepareStructuredAuthoredSiteCorrespondenceV2,
  type ColdFactProvider,
  type ColdPreparedRevision,
  type ColdProjectRevisionPreparer,
  failureCause,
} from "./project-revision-preparer.js";

/** Host-only full-snapshot admission. Neither operation relabels the predecessor. */
export interface ProjectReleaseUpgradeRequest {
  readonly kind: "project-upgrade" | "project-restore";
  readonly snapshot: ProjectSnapshotV3;
  readonly source: CompleteCanonicalProjectSourceV1;
  readonly assets: CompleteCanonicalProjectAssetsV1;
  readonly derivationContext: ResolvedDerivationContextV1;
  readonly metadata?: PendingRevisionMetadataV1;
  readonly restoreProvenance?: RestoreProvenanceV1;
  /**
   * A `project-upgrade` that admits a changed startup configuration under the installed authority
   * that accepted the head (`admitProjectStartupConfigurationV1` without installed-authority drift).
   * Its committed facts are kept for the next save, as a restore's are. Only that start sets it: a
   * release upgrade and an installed-authority start prove the new head by an explicit recovery,
   * which must derive rather than find these facts.
   */
  readonly startupConfiguration?: true;
}

export function createProjectReleaseUpgradePreparer(
  provider: ColdFactProvider,
  options: Readonly<{ readonly autoRepair?: boolean }> = Object.freeze({}),
) {
  const autoRepair = options.autoRepair === true;
  const pending = new WeakSet<ColdPreparedRevision>();
  const owner: Pick<ColdProjectRevisionPreparer, "retainAccepted" | "releasePrepared"> = {
    retainAccepted(prepared, accepted) {
      if (
        !pending.has(prepared) ||
        accepted.derivationAuthority.derivationContextId !== prepared.derivationContextId ||
        accepted.sourceManifestId !== prepared.facts.source.manifest.manifestId ||
        accepted.projectAssetManifestId !== prepared.facts.assets.manifest.manifestId
      ) {
        throw new TypeError("release upgrade settlement differs from its admitted candidate");
      }
      pending.delete(prepared);
    },
    releasePrepared(prepared) {
      pending.delete(prepared);
    },
  };
  return {
    owner,
    async prepare(request: ProjectReleaseUpgradeRequest, signal: AbortSignal) {
      const accepted = provider.accepted();
      if (
        accepted === null ||
        accepted.acceptedRevisionId !== request.snapshot.accepted.acceptedRevisionId ||
        accepted.acceptedRecordId !== request.snapshot.accepted.acceptedRecordId ||
        accepted.derivationAuthority.derivationContextId !== request.snapshot.derivationContextId
      ) {
        throw new TypeError("release upgrade basis differs from accepted history");
      }
      const loaded = await provider.loadAccepted({ kind: "accepted-revision", accepted });
      if (loaded.kind !== "loaded")
        throw new TypeError("release upgrade cannot load accepted source and identity material");
      // This is comparison material under the NEW compiler. Verify the complete
      // old source roster identity; never present it as old executable authority.
      // Accepted bytes already carry their repairs, so re-deriving them
      // never edits them: a stored `className` must keep its accepted spans.
      // The head was admitted under the policy that accepted it, so the new configuration's
      // policy checks (`node:` imports, SQLite SQL, URL imports) are off here: a repair that the
      // new policy admits is never refused for the head it replaces.
      const before = await deriveColdProjectFacts(
        {
          source: loaded.material.source,
          assets: loaded.material.assets,
          derivationContext: request.derivationContext,
          changedSourcePaths: [],
          changedAssetPaths: [],
          coldReason: "derivation-context-changed",
          recordStore: provider,
          rereadAdmitted: true,
        },
        signal,
        // The source can refuse under the new context, and that refusal keeps its own code.
      ).catch((error: unknown) => {
        throw failureCause(error);
      });
      const previousRoster = factAuthoredSiteRosterV1(before.facts.derived, accepted.head);
      if (previousRoster.rosterId !== accepted.authoredSites.rosterId) {
        throw new TypeError(
          "release upgrade cannot verify the previous source identities with this compiler",
        );
      }
      // Both record the dependency files of `request.source`: the ones the caller installed.
      // A source without them keeps the accepted ones.
      const nextSource: CompleteCanonicalProjectSourceV1 =
        request.source.dependencies === undefined
          ? Object.freeze({
              revision: 1,
              files: request.source.files,
              dependencies: before.facts.source.source.dependencies ?? [],
            })
          : request.source;
      const next = await deriveColdProjectFacts(
        {
          source: nextSource,
          assets: request.assets,
          derivationContext: request.derivationContext,
          recordStore: provider,
          // A complete successor can remove paths. The affected-owner census must
          // see those removals too, especially when restore returns to an older tree.
          changedSourcePaths: [
            ...new Set([
              ...before.facts.source.source.files.map((file) => file.path),
              ...request.source.files.map((file) => file.path),
            ]),
          ],
          changedAssetPaths: [
            ...new Set([
              ...before.facts.assets.complete.assets.map((asset) => asset.path),
              ...request.assets.assets.map((asset) => asset.path),
            ]),
          ],
          coldReason: "derivation-context-changed",
          autoRepair,
        },
        signal,
        // A refusal of the successor under the new policy keeps its own code.
      ).catch((error: unknown) => {
        throw failureCause(error);
      });
      const blocking = agentPositionedColdDiagnosticsV1(
        next.facts,
        next.facts.diagnostics.filter((row) => row.code !== "KST_UNRESOLVED_IMPORT"),
      );
      if (blocking.length !== 0)
        throw new Error(blocking.map((row) => `${row.code}: ${row.message}`).join("\n"));
      const rowsOf = (source: CompleteCanonicalProjectSourceV1) =>
        [...source.files, ...(source.dependencies ?? [])].map((file) => [file.path, file] as const);
      const priorFiles = new Map(rowsOf(before.facts.source.source));
      const nextFiles = new Map(rowsOf(next.facts.source.source));
      const sourceDelta = admitCanonicalProjectSourceDelta({
        revision: 1,
        fromSourceManifestId: accepted.sourceManifestId,
        mutations: (
          await Promise.all(
            [...new Set([...priorFiles.keys(), ...nextFiles.keys()])].sort().map(async (path) => {
              const prior = priorFiles.get(path);
              const after = nextFiles.get(path);
              if (
                prior !== undefined &&
                after !== undefined &&
                prior.kind === after.kind &&
                Buffer.from(prior.bytes).equals(Buffer.from(after.bytes))
              )
                return [];
              return [
                {
                  path,
                  before:
                    prior === undefined
                      ? null
                      : {
                          kind: prior.kind,
                          contentId: await projectSourceContentId(prior.bytes),
                          byteLength: prior.bytes.byteLength,
                        },
                  after: after === undefined ? null : { kind: after.kind, bytes: after.bytes },
                },
              ];
            }),
          )
        ).flat(),
      });
      // An asset the same on both sides is no mutation; the canonical delta refuses one.
      const priorAssets = new Map(
        before.facts.assets.saved.map((asset) => [asset.path, asset] as const),
      );
      const nextAssets = new Map(
        next.facts.assets.saved.map((asset) => [asset.path, asset] as const),
      );
      const assetPaths = [...new Set([...priorAssets.keys(), ...nextAssets.keys()])]
        .sort()
        .filter((path) => {
          const prior = priorAssets.get(path);
          const after = nextAssets.get(path);
          return (
            prior === undefined ||
            after === undefined ||
            prior.contentId !== after.contentId ||
            prior.byteLength !== after.byteLength
          );
        });
      const assetDelta = deriveColdProjectAssetDeltaV1(before.facts, next.facts, assetPaths);
      const occurrenceRequest = prospectiveAcceptedOccurrenceRequestV2({
        revision: 2,
        kind: "successor",
        from: { head: accepted.head, acceptedRevisionId: accepted.acceptedRevisionId },
        sourceDelta,
        assetDelta,
        normalizedProjectRevisionId: next.facts.normalized.revision.normalizedProjectRevisionId,
        headProjectId: next.facts.normalized.revision.normalizedProjectRevisionId,
      });
      const nextHead = {
        ...accepted.head,
        seq: accepted.head.seq + 1,
        projectId: next.facts.normalized.revision.normalizedProjectRevisionId,
      };
      // The edit's declaration pairing without hints. `before` is the accepted source
      // derived under the new context, so equal content keeps its id and a moved declaration
      // pairs as in an edit.
      const { rows: declarations, candidates: declarationCandidates } =
        declarationCorrespondenceEvidenceV1({
          previous: before.facts.derived,
          next: next.facts.derived,
          previousHead: accepted.head,
          nextHead,
        });
      const authoredSites = await prepareStructuredAuthoredSiteCorrespondenceV2({
        previous: before.facts.derived,
        next: next.facts.derived,
        previousHead: accepted.head,
        nextHead,
        previousSource: before.facts.source,
        nextSource: next.facts.source,
        declarations,
        declarationCandidates,
        authenticatedOriginMaps: [],
      });
      const dependencyChanged = sourceDelta.mutations.some((row) =>
        isProjectDependencyPath(row.path),
      );
      const changesAuthoredSource = sourceDelta.mutations.some(
        (row) => !isProjectDependencyPath(row.path),
      );
      const prepared = Object.freeze<ColdPreparedRevision>({
        input: {
          kind: "project-change",
          changeKind: dependencyChanged ? "dependency" : "source-change",
          changeId: hashCanonicalId(
            "b3:",
            new TextEncoder().encode(
              `${request.kind === "project-restore" ? "project-restore-v1" : "release-upgrade-v1"}\0${occurrenceRequest.requestId}\0${request.derivationContext.id}`,
            ),
          ),
        },
        admissionConfiguration: request.derivationContext.admissionConfiguration,
        derivationContextId: request.derivationContext.id,
        occurrenceRequest,
        facts: next.facts,
        correspondence: { kind: "successor", value: authoredSites.correspondence },
        authoredSites,
        ...(changesAuthoredSource ? { changesAuthoredSource: true as const } : {}),
      });
      pending.add(prepared);
      return {
        kind: "prepared" as const,
        mode: "cold" as const,
        prepared,
        accepted,
        work: mergeColdDerivationWork(before.work, next.work),
      };
    },
  };
}
