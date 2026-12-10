import { libraryBindingFromBytes } from "@karst/atlas";
import type { PreparedNfRecord } from "@karst/nf-interpreter";
import { prepareProgramStylePublicationV1 } from "./program-styles.js";
import type { ProjectSessionAuthorities } from "./session-authorities.js";
import type { InstalledKarstRuntimeAuthority } from "./installed-runtime-authority.js";
import {
  prepareFinalBoundProjectPublicationV2,
  projectBrowserShellRuntimeArtifact,
  projectServingContractArtifact,
  type BoundProjectPublication,
} from "./publication-store.js";
import { projectPublishedFileBytes, projectServerPieceBytes } from "./publication-reader.js";
import { loadFrozenProjectRuntimeInputs } from "./publication-frozen.js";
import type {
  DeliveryArtifactV2,
  FinalProjectPublicationBuilderV2,
} from "./project-authoring-host.js";
import {
  ownDeliveryArtifactV2,
  ownIssuedInterpretedDeliveryArtifactV2,
} from "./project-authoring-host.js";
import type { ProjectActivityEmit } from "./activity.js";
import { canonicalPublicationJson } from "./publication-receipt.js";
import {
  issuedRecordOfPreparedV1,
  type IssuedRecordRetentionV1,
} from "./interpreted-successor-issuer.js";
import {
  InterpretedClosureMissingError,
  issuedServerRecordOf,
  type IssuedServerRecord,
} from "@karst/app-host/publication";

export interface CreateFinalProjectPublicationBuilderV2Input {
  readonly authorities: () => Promise<ProjectSessionAuthorities>;
  /** A function when the dependency state can change while the builder lives. */
  readonly installedRuntimeAuthority:
    | InstalledKarstRuntimeAuthority
    | (() => InstalledKarstRuntimeAuthority);
  readonly emit?: ProjectActivityEmit;
  /**
   * The gateway's NF record retention: each built publication's record and
   * its accepted transition are leased there, so a release successor carries state correspondence.
   */
  readonly interpreted?: IssuedRecordRetentionV1;
  /** The gateway's served publication, whose stored style index a build with its CSS reuses. */
  readonly servedPublication?: () => BoundProjectPublication | undefined;
}

/**
 * Leases held for the newest built publications. Bounded: the gateway retains its active release
 * and `RECENT_RELEASES` (4) predecessors; a build that never becomes active ages out.
 */
const INTERPRETED_LEASE_WINDOW = 8;

/**
 * The interpreted server data a publication carries for `record` (its `server-data` files): the
 * record root, its host-binding parts and its units, by id.
 */
export function interpretedServerDataOfV1(
  record: IssuedServerRecord,
): readonly { readonly id: string; readonly bytes: Uint8Array }[] {
  return [
    { id: record.id, bytes: record.recordBytes },
    ...[...record.recordParts].map(([id, bytes]) => ({ id, bytes })),
    ...[...record.units].map(([id, bytes]) => ({ id, bytes })),
  ];
}

function artifact(id: string, bytes: Uint8Array): DeliveryArtifactV2 {
  return ownDeliveryArtifactV2({ id: id as `b3:${string}`, bytes });
}

/** Build the immutable serving closure from exact prepared owners before WAL append. */
export function createFinalProjectPublicationBuilderV2(
  input: CreateFinalProjectPublicationBuilderV2Input,
): FinalProjectPublicationBuilderV2 {
  const leases: Array<() => void> = [];
  /**
   * The newest built client record, with its decoded units: most pages run it when the next build
   * becomes active, so the next build's client unit deltas are computed against it.
   */
  let previousPrepared: PreparedNfRecord | undefined;
  return Object.freeze({
    async build(value: Parameters<FinalProjectPublicationBuilderV2["build"]>[0]) {
      let completed = 0;
      let artifacts: readonly DeliveryArtifactV2[] = Object.freeze([]);
      try {
        const authorities = await input.authorities();
        const interpreted = value.clientPublication.interpreted;
        // The server image names its NF record by id; its issuer is this process
        // (publish retained it), and accepted history stores the record and units from here on.
        const serverRecord =
          value.serverRecordId === undefined
            ? undefined
            : issuedServerRecordOf(value.serverRecordId);
        if (value.serverRecordId !== undefined && serverRecord === undefined) {
          throw new InterpretedClosureMissingError(value.serverRecordId, null);
        }
        const clientData =
          interpreted === undefined
            ? []
            : [
                { id: interpreted.prepared.id, bytes: interpreted.prepared.recordBytes },
                ...[...interpreted.prepared.recordParts].map(([id, bytes]) => ({ id, bytes })),
                ...[...interpreted.prepared.units.values()].map((unit) => ({
                  id: unit.id,
                  bytes: unit.bytes,
                })),
              ];
        const serverData =
          serverRecord === undefined ? [] : interpretedServerDataOfV1(serverRecord);
        const interpretedClosure =
          interpreted === undefined && serverRecord === undefined
            ? undefined
            : Object.freeze({
                clientRecordId: (interpreted?.prepared.id ?? null) as `b3:${string}` | null,
                serverRecordId: (serverRecord?.id ?? null) as `b3:${string}` | null,
                unitIds: Object.freeze(
                  [
                    ...new Set([
                      ...[...(interpreted?.prepared.units.values() ?? [])].map((unit) => unit.id),
                      ...(serverRecord?.units.keys() ?? []),
                    ]),
                  ].sort() as `b3:${string}`[],
                ),
                // Each record's host-binding parts: plain content ids, one per module.
                partIds: Object.freeze(
                  [
                    ...new Set([
                      ...(interpreted?.prepared.recordParts.keys() ?? []),
                      ...(serverRecord?.recordParts.keys() ?? []),
                    ]),
                  ].sort(),
                ),
              });
        if (authorities.styleAuthority === undefined) {
          throw new TypeError("final publication style authority is not composed");
        }
        // A library link module loads partition modules; they are served beside it.
        const links = [
          value.clientPublication.ecosystem,
          ...value.clientPublication.dynamicModules,
          ...(value.clientPublication.uiBrowserModules ?? []),
        ].filter(
          (module) => module !== undefined && libraryBindingFromBytes(module.bytes) !== undefined,
        );
        const libraryModules = [
          ...new Map(
            (await Promise.all(links.map((link) => authorities.libraryModulesOf(link!))))
              .flat()
              .map((module) => [module.hash, module]),
          ).values(),
        ].sort((left, right) => (left.hash < right.hash ? -1 : left.hash > right.hash ? 1 : 0));
        const libraryModuleIds = Object.freeze(
          libraryModules.map((module) => module.hash as `b3:${string}`),
        );
        const publication = await prepareFinalBoundProjectPublicationV2({
          occurrence: value.occurrence,
          sourceTarget: value.sourceTarget,
          ...(value.correspondence === undefined ? {} : { correspondence: value.correspondence }),
          previous: input.servedPublication?.(),
          applicationPlan: value.applicationPlan,
          signalPlan: value.signalPlan,
          removedSlots: value.removedSlots,
          client: value.clientPublication,
          libraryModules,
          ...(interpreted === undefined
            ? {}
            : {
                interpreted: Object.freeze({
                  recordId: interpreted.prepared.id,
                  artifacts: Object.freeze(clientData),
                }),
              }),
          ...(serverRecord === undefined
            ? {}
            : {
                serverInterpreted: Object.freeze({
                  recordId: serverRecord.id,
                  artifacts: Object.freeze(serverData),
                }),
              }),
          serverArtifact: value.serverArtifact,
          facts: value.facts,
          style: value.style,
          selectedCssEntries: value.selectedCssEntries,
          programStyle: await prepareProgramStylePublicationV1({
            ...(value.styleCorpus === undefined ? {} : { corpus: value.styleCorpus }),
            css:
              value.style === null
                ? ""
                : new TextDecoder().decode(value.style.material.artifact.css.bytes),
            authorities,
            served: input.servedPublication?.(),
          }),
          styleAuthority: authorities.styleAuthority,
          runtimeInputs: await loadFrozenProjectRuntimeInputs(
            typeof input.installedRuntimeAuthority === "function"
              ? input.installedRuntimeAuthority()
              : input.installedRuntimeAuthority,
          ),
          ...(value.prepared.admissionConfiguration.reactiveJournal === true
            ? { reactiveJournal: true as const }
            : {}),
        });
        if (publication.receipt.clientImageId !== value.clientPublication.compilerExecutionId) {
          throw new TypeError("final publication client differs from prepared client authority");
        }
        const browser = await projectBrowserShellRuntimeArtifact(publication);
        const style =
          value.style === null
            ? undefined
            : Object.freeze({
                acceptedStyleStateId: value.style.binding.acceptedStyleStateId,
                styleArtifactId: value.style.binding.artifactId,
              });
        const debugArtifacts = [
          ...new Map(
            publication.material.files
              .filter((file) => file.role === "client-debug")
              .map((file) => [file.digest, artifact(file.digest, projectPublishedFileBytes(file))]),
          ).values(),
        ];
        const debugArtifactIds = Object.freeze(debugArtifacts.map((entry) => entry.id).sort());
        // The server artifact names its canonical project module statements, assets, owner rows
        // and large byte fields by piece id; each piece is a delivery artifact, so an edit stores
        // and carries only the pieces it changed.
        const serverPieces = publication.material.files
          .filter((file) => file.role === "server-piece")
          .map((file) => artifact(file.digest, projectServerPieceBytes(file)));
        const serverPieceIds = Object.freeze(serverPieces.map((entry) => entry.id).sort());
        const serving = await projectServingContractArtifact(
          {
            browserShellRuntimeId: browser.contentId,
            clientArtifactId: value.clientPublication.compilerExecutionId,
            projectId: value.occurrence.head.projectId,
            publication,
            serverArtifactId: value.serverArtifact.id,
            styleArtifactId: style?.styleArtifactId ?? null,
          },
          new Set([
            ...(value.clientPublication.cold === undefined
              ? []
              : [value.clientPublication.cold.hash]),
            value.serverArtifact.id,
            ...value.ecosystemArtifacts.map((owner) => owner.id),
            ...libraryModules.map((module) => module.hash),
            ...debugArtifactIds,
            ...serverPieceIds,
            // Interpreted records and units are delivery artifacts, so the serving contract names
            // them instead of inlining them in every revision.
            ...[...clientData, ...serverData].map((entry) => entry.id),
          ]),
        );
        const publicationPieceIds = Object.freeze(
          [
            ...new Set([
              ...(value.clientPublication.cold === undefined
                ? []
                : [value.clientPublication.cold.hash as `b3:${string}`]),
              ...serving.pieces.map((piece) => piece.id),
            ]),
          ].sort(),
        );
        artifacts = Object.freeze([
          ...(value.clientPublication.cold === undefined
            ? []
            : [artifact(value.clientPublication.cold.hash, value.clientPublication.cold.bytes)]),
          ownDeliveryArtifactV2(value.serverArtifact),
          ...value.ecosystemArtifacts.map(ownDeliveryArtifactV2),
          ...libraryModules.map((module) => artifact(module.hash, module.bytes)),
          ...debugArtifacts,
          ...serverPieces,
          ...[
            ...new Map([...clientData, ...serverData].map((entry) => [entry.id, entry])).values(),
          ].map((entry) => ownIssuedInterpretedDeliveryArtifactV2(entry.id, entry.bytes)),
          artifact(browser.contentId, browser.publication.bytes),
          artifact(serving.contentId, serving.publication.bytes),
          ...serving.pieces.map((piece) => artifact(piece.id, piece.bytes)),
        ]);
        completed = 1;
        if (interpreted !== undefined && input.interpreted !== undefined) {
          leases.push(
            input.interpreted.retain(
              issuedRecordOfPreparedV1(interpreted.prepared, previousPrepared),
              interpreted.transition === undefined
                ? undefined
                : Object.freeze({ ...interpreted.transition, step: "accepted" as const }),
            ),
          );
          while (leases.length > INTERPRETED_LEASE_WINDOW) leases.shift()!();
          previousPrepared = interpreted.prepared;
        }
        const warnings = new Map(
          (value.clientPublication.sourceMapWarnings ?? []).map((warning) => [
            canonicalPublicationJson(warning),
            warning,
          ]),
        );
        for (const [, warning] of [...warnings].sort(([left], [right]) =>
          left < right ? -1 : left > right ? 1 : 0,
        )) {
          try {
            input.emit?.(
              Object.freeze({
                kind: "note",
                component: "source-maps",
                level: "warn",
                message: warning.message,
                detail: Object.freeze({ head: value.occurrence.head, diagnostic: warning }),
              }),
            );
          } catch {
            // Diagnostic observation cannot change the verified publication result.
          }
        }
        return Object.freeze({
          intent: Object.freeze({
            revision: 4 as const,
            head: value.occurrence.head,
            sourceTarget: value.sourceTarget,
            sourceManifestId: value.occurrence.sourceManifestId,
            projectAssetManifestId: value.occurrence.projectAssetManifestId,
            content: Object.freeze({
              kind: "install-required" as const,
              expectedWorkspaceRevision: value.expectedWorkspaceRevision ?? null,
            }),
            normalizedProjectRevisionId: value.occurrence.normalizedProjectRevisionId,
            clientArtifactId: value.clientPublication.compilerExecutionId,
            serverArtifactId: value.serverArtifact.id,
            ...(value.prepared.ecosystem === undefined
              ? {}
              : { ecosystem: value.prepared.ecosystem }),
            ...(style === undefined ? {} : { style }),
            browserShellRuntimeId: browser.contentId,
            servingContractId: serving.contentId,
            ...(debugArtifactIds.length === 0 ? {} : { debugArtifactIds }),
            ...(interpretedClosure === undefined ? {} : { interpreted: interpretedClosure }),
            ...(serverPieceIds.length === 0 ? {} : { serverPieceIds }),
            ...(libraryModuleIds.length === 0 ? {} : { libraryModuleIds }),
            ...(publicationPieceIds.length === 0 ? {} : { publicationPieceIds }),
          }),
          artifacts,
        });
      } finally {
        value.observeWork(
          Object.freeze({
            phase: "artifact-collection" as const,
            attemptsStarted: 1,
            attemptsCompleted: completed,
            artifactCount: artifacts.length,
            artifactBytes: artifacts.reduce((sum, entry) => sum + entry.bytes.byteLength, 0),
            partitionNodesVisited: 0,
            partitionOwnersVisited: 0,
            inputModuleBytes: 0,
          }),
        );
      }
    },
  });
}
