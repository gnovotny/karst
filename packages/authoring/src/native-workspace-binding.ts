import { workCount, workMark } from "@karst/crypto/work";
import type { CandidateKey } from "@karst/atlas";

import type {
  NativeAcceptedSnapshotV2,
  NativeAuthoringRequestV2,
  NativeWorkspaceAcknowledgementWorkV2,
  NativeWorkspaceBindingAttemptWorkV2,
  NativeWorkspaceBindingConfirmationV2,
  NativeWorkspaceBindingDependenciesV2,
  NativeWorkspaceBindingStatusV2,
  NativeWorkspaceBindingV2,
  NativeWorkspaceAcceptedInstallationAttemptV2,
  NativeWorkspaceContentInstallerV2,
  NativeWorkspaceContentInstallationWorkV2,
  NativeWorkspaceSynchronizationQueryV2,
  NativeWorkspaceSnapshotterV2,
} from "./native-workspace-binding-contracts.js";
import {
  abandonProjectAuthoringAttemptV1,
  type ProjectAuthoringAssessmentAttemptV2,
  type ProjectAuthoringCandidateV2,
  type ProjectAuthoringCommitAttemptV2,
} from "./project-authoring.js";
import {
  canonicalProjectContentAcknowledgement,
  immutableScriptSnapshot,
  savedProjectAssetV1,
  type ProjectContentAcknowledgementV2,
  type SavedProjectAssetV1,
  type SavedProjectSourceV2,
  type SavedWorkspaceRevisionV2,
  type WorkspaceRevisionRefV2,
} from "./project-preparation-foundation.js";
import {
  acceptedNativeInstallationMaterialOfV1,
  type AcceptedNativeInstallationMaterialV1,
} from "./accepted-project-history/native-installation-material.js";
import {
  nativeWorkspaceAcceptedInstallationPlanV2,
  nativeWorkspaceMatchesAcceptedInstallationV2,
  type NativeWorkspaceAcceptedInstallationPlanV2,
  type NativeWorkspaceAcceptedInstallationWorkV2,
} from "./native-workspace-installation.js";
import { sourceBlobRefOf } from "./source-blob-ref.js";
import { admissionReasonDiagnosticsV1 } from "./project-admission-policy.js";
import { publishInstalledMeasurement } from "./installed-measurement.js";

/** Edit latency attribution; a no-op without a measurement subscriber. */
const editStage = (phase: string): void =>
  publishInstalledMeasurement(() => ({ kind: "edit-stage", phase }));

type MutableAcknowledgementWork = {
  readonly phase: NativeWorkspaceAcknowledgementWorkV2["phase"];
} & {
  -readonly [Key in Exclude<keyof NativeWorkspaceAcknowledgementWorkV2, "phase">]: number;
};

interface MutableAttemptWork {
  capture: NativeWorkspaceBindingAttemptWorkV2["capture"][number][];
  authoring: NativeWorkspaceBindingAttemptWorkV2["authoring"][number][];
  acknowledgement: NativeWorkspaceBindingAttemptWorkV2["acknowledgement"][number][];
  recovery: NativeWorkspaceBindingAttemptWorkV2["recovery"][number][];
}

interface PendingConfirmation {
  readonly candidate: ProjectAuthoringCandidateV2;
  readonly request: NativeAuthoringRequestV2;
  readonly captured: SavedWorkspaceRevisionV2;
  readonly accepted: NativeAcceptedSnapshotV2;
  readonly acknowledgement: ProjectContentAcknowledgementV2;
}

interface PendingInstallationWitness {
  readonly acceptedRevisionId: string;
  readonly acceptedRecordId: string;
  readonly intentId: string;
  readonly captured: SavedWorkspaceRevisionV2;
}

interface RetainedVerifiedSynchronization {
  readonly acceptedRevisionId: string;
  readonly acceptedRecordId: string;
  readonly workspace: WorkspaceRevisionRefV2;
}

/** The bare outcome of a step whose signal aborted: the attempt ends `cancelled`, and no fault. */
const isCancelledRow = (row: unknown): boolean =>
  typeof row === "object" &&
  row !== null &&
  !("code" in row) &&
  "kind" in row &&
  row.kind === "cancelled";

/**
 * Whether the folder holds a save newer than an accepted head that is already acknowledged. Such a
 * save stays on disk for native authoring to assess; it is not an installation problem.
 */
export const workspaceAdvancedPastAcknowledgedHeadV2 = (
  acknowledged: ProjectContentAcknowledgementV2 | null,
  head: ProjectContentAcknowledgementV2["head"],
  workspace: WorkspaceRevisionRefV2,
): boolean =>
  acknowledged !== null &&
  acknowledged.attachmentId === workspace.attachmentId &&
  sameHead(acknowledged.head, head) &&
  acknowledged.workspace.contentId !== workspace.contentId;

const acceptedInstallationHoldDiagnostic = (
  path: string,
  reason: "new-plan-required" | "partial" = "new-plan-required",
  message = "accepted source and asset installation did not reach an exact acknowledgement",
) =>
  Object.freeze({
    code: "KST_SOURCE_INSTALL_HELD" as const,
    fault: "user" as const,
    message,
    repair: Object.freeze({
      id: "apply-source-plan-manually" as const,
      params: Object.freeze({
        component: "project-source-installation" as const,
        path,
        reason,
      }),
    }),
  });

/**
 * A durable acknowledgement whose workspace names a later binding incarnation than the live lease:
 * the lease metadata was rolled back beneath it. Permanent until an operator repairs the lease.
 */
const futureBindingIncarnationDiagnostic = Object.freeze({
  code: "KST_ACCEPTED_ARTIFACT_CORRESPONDENCE_FAILED" as const,
  fault: "system" as const,
  message:
    "durable source acknowledgement was written by a later binding incarnation than the live lease",
  repair: Object.freeze({
    id: "report-system-fault" as const,
    params: Object.freeze({
      component: "durable-acknowledgement" as const,
      reason: "future-binding-incarnation" as const,
    }),
  }),
});

const emptyAcknowledgementWork = (
  phase: NativeWorkspaceAcknowledgementWorkV2["phase"],
): MutableAcknowledgementWork => ({
  phase,
  loadsStarted: 0,
  loadsCompleted: 0,
  sourceBlobReadsStarted: 0,
  sourceBlobReadsCompleted: 0,
  assetBlobReadsStarted: 0,
  assetBlobReadsCompleted: 0,
  sourceBlobPutsStarted: 0,
  sourceBlobPutsCompleted: 0,
  assetBlobPutsStarted: 0,
  assetBlobPutsCompleted: 0,
  advancesStarted: 0,
  advancesCompleted: 0,
});

const emptyAttemptWork = (): MutableAttemptWork => ({
  capture: [],
  authoring: [],
  acknowledgement: [],
  recovery: [],
});

type MutableInstallationWork = {
  -readonly [Key in keyof NativeWorkspaceAcceptedInstallationWorkV2]: number;
};

const emptyInstallationWork = (): MutableInstallationWork => ({
  acceptedCodecCallsStarted: 0,
  acceptedCodecCallsCompleted: 0,
  intentCodecCallsStarted: 0,
  intentCodecCallsCompleted: 0,
  sourceOwnershipStarted: 0,
  sourceOwnershipCompleted: 0,
  sourceUnitsOwned: 0,
  sourceBytesOwned: 0,
  sourceHashesStarted: 0,
  sourceHashesCompleted: 0,
  sourceTreesStarted: 0,
  sourceTreesCompleted: 0,
  sourceTreeBlobHashes: 0,
  sourceTreeOperations: 0,
  assetOwnershipStarted: 0,
  assetOwnershipCompleted: 0,
  assetUnitsOwned: 0,
  assetBytesOwned: 0,
  assetHashesStarted: 0,
  assetHashesCompleted: 0,
  assetTreesStarted: 0,
  assetTreesCompleted: 0,
  assetTreeNodesWritten: 0,
});

type MutableContentInstallationWork = {
  -readonly [Key in keyof NativeWorkspaceContentInstallationWorkV2]: number;
};

const emptyContentInstallationWork = (): MutableContentInstallationWork => ({
  scansStarted: 0,
  scansCompleted: 0,
  directoriesRead: 0,
  entriesEnumerated: 0,
  filesRead: 0,
  bytesRead: 0,
  hashesStarted: 0,
  hashesCompleted: 0,
  workspaceIdsStarted: 0,
  workspaceIdsCompleted: 0,
  mutationsStarted: 0,
  mutationsCompleted: 0,
  bytesWritten: 0,
  deletesCompleted: 0,
});

const freezeAttemptWork = (work: MutableAttemptWork): NativeWorkspaceBindingAttemptWorkV2 =>
  Object.freeze({
    capture: Object.freeze([...work.capture]),
    authoring: Object.freeze([...work.authoring]),
    acknowledgement: Object.freeze([...work.acknowledgement]),
    recovery: Object.freeze([...work.recovery]),
  });

const sameWorkspace = (left: WorkspaceRevisionRefV2, right: WorkspaceRevisionRefV2): boolean =>
  left.attachmentId === right.attachmentId &&
  left.bindingIncarnation === right.bindingIncarnation &&
  left.generation === right.generation &&
  left.contentId === right.contentId;

const continuesRecoveredWorkspace = (
  recovered: WorkspaceRevisionRefV2,
  captured: WorkspaceRevisionRefV2,
): boolean =>
  recovered.attachmentId === captured.attachmentId &&
  recovered.bindingIncarnation === captured.bindingIncarnation &&
  recovered.generation <= captured.generation &&
  recovered.contentId === captured.contentId;

/** Phases that are a verdict on the status's workspace capture, which a refresh would repeat. */
const SETTLED_ON_CAPTURE = new Set<NativeWorkspaceBindingStatusV2["phase"]>([
  "synchronized",
  "refused",
  "awaiting-confirmation",
  "cold-required",
]);

const sameHead = (
  left: ProjectContentAcknowledgementV2["head"],
  right: ProjectContentAcknowledgementV2["head"],
): boolean =>
  left.sessionId === right.sessionId &&
  left.walEpoch === right.walEpoch &&
  left.seq === right.seq &&
  left.projectId === right.projectId;

/**
 * `earlier` precedes `later` in one accepted history: the same session and WAL epoch, a lower
 * sequence. `projectId` is each revision's own normalized id, so it differs between them.
 */
const earlierHead = (
  earlier: ProjectContentAcknowledgementV2["head"],
  later: ProjectContentAcknowledgementV2["head"],
): boolean =>
  earlier.sessionId === later.sessionId &&
  earlier.walEpoch === later.walEpoch &&
  earlier.seq < later.seq;

/**
 * The captured folder holds the content `earlier` names: a revision before `head` in this history
 * (the newest folder content the binding knows, `newestKnownContent`), seen by the same binding
 * incarnation at that generation or a later one. That content is in accepted history, so the folder
 * carries no save, whatever its generation.
 */
const holdsEarlierAcceptedContent = (
  captured: WorkspaceRevisionRefV2,
  earlier: {
    readonly workspace: WorkspaceRevisionRefV2;
    readonly head: ProjectContentAcknowledgementV2["head"];
  } | null,
  head: ProjectContentAcknowledgementV2["head"],
): boolean =>
  earlier !== null &&
  earlierHead(earlier.head, head) &&
  earlier.workspace.attachmentId === captured.attachmentId &&
  earlier.workspace.bindingIncarnation === captured.bindingIncarnation &&
  earlier.workspace.generation <= captured.generation &&
  earlier.workspace.contentId === captured.contentId;

const ownCandidateKey = (
  workspace: WorkspaceRevisionRefV2,
  accepted: NativeAcceptedSnapshotV2,
): CandidateKey =>
  Object.freeze({
    workspace: Object.freeze({ ...workspace }),
    head: Object.freeze({ ...accepted.accepted.head }) as CandidateKey["head"],
    derivationFingerprint: accepted.derivationContext.id,
  });

const ownAcceptedSnapshot = (snapshot: NativeAcceptedSnapshotV2): NativeAcceptedSnapshotV2 => {
  if (
    !Object.isFrozen(snapshot) ||
    !Object.isFrozen(snapshot.accepted) ||
    !Object.isFrozen(snapshot.derivationContext)
  ) {
    throw new TypeError("accepted snapshot accessor must return exact immutable values");
  }
  if (snapshot.accepted.derivationAuthority.derivationContextId !== snapshot.derivationContext.id) {
    throw new TypeError("accepted snapshot derivation authority is not current");
  }
  return Object.freeze({
    accepted: snapshot.accepted,
    derivationContext: snapshot.derivationContext,
  });
};

const currentObservationProof = (
  revision: SavedWorkspaceRevisionV2,
): ProjectContentAcknowledgementV2["observationProof"] | null => {
  if (revision.watchCursors.length !== 1) return null;
  const cursor = revision.watchCursors[0]!;
  return Object.freeze({ adapter: cursor.adapter, cursor: cursor.cursor });
};

function exactCapturedAcknowledgement(
  revision: SavedWorkspaceRevisionV2,
  accepted: NativeAcceptedSnapshotV2,
  acknowledgement: ProjectContentAcknowledgementV2,
): boolean {
  return (
    sameWorkspace(revision.ref, acknowledgement.workspace) &&
    sameHead(accepted.accepted.head, acknowledgement.head)
  );
}

type AcknowledgedContent = Readonly<{
  sources: readonly SavedProjectSourceV2[];
  assets: readonly SavedProjectAssetV1[];
}>;

/** The content of an acknowledgement this binding advanced or loaded, keyed by its rows. */
type RetainedAcknowledgedContent = Readonly<{
  acknowledgement: ProjectContentAcknowledgementV2;
  content: AcknowledgedContent;
}>;

/** Two acknowledgements name the same content when their source and asset rows match in order. */
function sameAcknowledgedContentRows(
  left: ProjectContentAcknowledgementV2,
  right: ProjectContentAcknowledgementV2,
): boolean {
  if (left === right) return true;
  if (left.sources.length !== right.sources.length || left.assets.length !== right.assets.length)
    return false;
  for (let index = 0; index < left.sources.length; index++) {
    const a = left.sources[index]!;
    const b = right.sources[index]!;
    if (
      a.canonicalPath !== b.canonicalPath ||
      a.contentHash !== b.contentHash ||
      a.blobRef !== b.blobRef
    )
      return false;
  }
  for (let index = 0; index < left.assets.length; index++) {
    const a = left.assets[index]!;
    const b = right.assets[index]!;
    if (
      a.path !== b.path ||
      a.contentId !== b.contentId ||
      a.byteLength !== b.byteLength ||
      a.mimeType !== b.mimeType ||
      a.blobRef !== b.blobRef
    )
      return false;
  }
  return true;
}

/**
 * The captured content an advanced acknowledgement names, in its row order, as
 * `loadAcknowledgedContent` would read it back; null when a row has no exact captured match.
 */
function capturedAcknowledgedContent(
  acknowledgement: ProjectContentAcknowledgementV2,
  captured: SavedWorkspaceRevisionV2,
): RetainedAcknowledgedContent | null {
  const sources = new Map(captured.sources.map((source) => [source.canonicalPath, source]));
  const assets = new Map(captured.assets.map((asset) => [asset.path, asset]));
  const contentSources: SavedProjectSourceV2[] = [];
  for (const row of acknowledgement.sources) {
    const source = sources.get(row.canonicalPath);
    if (source === undefined || source.contentHash !== row.contentHash) return null;
    contentSources.push(source);
  }
  const contentAssets: SavedProjectAssetV1[] = [];
  for (const row of acknowledgement.assets) {
    const asset = assets.get(row.path);
    if (
      asset === undefined ||
      asset.contentId !== row.contentId ||
      asset.byteLength !== row.byteLength ||
      asset.mimeType !== row.mimeType
    )
      return null;
    contentAssets.push(asset);
  }
  return Object.freeze({
    acknowledgement,
    content: Object.freeze({
      sources: Object.freeze(contentSources),
      assets: Object.freeze(contentAssets),
    }),
  });
}

/** The acknowledgement names exactly the sources and assets an accepted installation targets. */
function acknowledgesInstallationTarget(
  acknowledgement: ProjectContentAcknowledgementV2,
  plan: NativeWorkspaceAcceptedInstallationPlanV2,
): boolean {
  const sources = new Map(
    acknowledgement.sources.map((row) => [row.canonicalPath, row.contentHash]),
  );
  const assets = new Map(acknowledgement.assets.map((row) => [row.path, row]));
  return (
    sources.size === plan.targetSources.length &&
    plan.targetSources.every((row) => sources.get(row.path) === row.contentHash) &&
    assets.size === plan.targetAssets.length &&
    plan.targetAssets.every((row) => {
      const asset = assets.get(row.path);
      return (
        asset?.contentId === row.contentId &&
        asset.byteLength === row.byteLength &&
        asset.mimeType === row.mimeType
      );
    })
  );
}

async function loadAcknowledgedContent(
  dependencies: NativeWorkspaceBindingDependenciesV2,
  acknowledgement: ProjectContentAcknowledgementV2,
  work: MutableAcknowledgementWork,
): Promise<AcknowledgedContent> {
  const sources: SavedProjectSourceV2[] = [];
  for (const source of acknowledgement.sources) {
    work.sourceBlobReadsStarted += 1;
    const bytes = await dependencies.contentBlobs.read(source.blobRef);
    work.sourceBlobReadsCompleted += 1;
    // `read` verified the bytes against their ref; the ref names exactly this content hash.
    if (bytes === undefined || source.blobRef !== sourceBlobRefOf(source.contentHash)) {
      throw new TypeError(`acknowledged source blob is unavailable: ${source.canonicalPath}`);
    }
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    sources.push(
      Object.freeze({
        canonicalPath: source.canonicalPath,
        contentHash: source.contentHash,
        bytes: new Uint8Array(bytes),
        scriptSnapshot: immutableScriptSnapshot(text),
      }),
    );
  }
  const assets: SavedProjectAssetV1[] = [];
  for (const asset of acknowledgement.assets) {
    work.assetBlobReadsStarted += 1;
    const bytes = await dependencies.contentBlobs.read(asset.blobRef);
    work.assetBlobReadsCompleted += 1;
    if (bytes === undefined || bytes.byteLength !== asset.byteLength) {
      throw new TypeError(`acknowledged asset blob is unavailable: ${asset.path}`);
    }
    // The saved asset computes its content id once; it is compared rather than hashed again.
    const saved = savedProjectAssetV1(asset.path, bytes);
    if (saved.contentId !== asset.contentId) {
      throw new TypeError(`acknowledged asset blob is unavailable: ${asset.path}`);
    }
    if (saved.mimeType !== asset.mimeType) {
      throw new TypeError(`acknowledged asset MIME changed: ${asset.path}`);
    }
    assets.push(saved);
  }
  return Object.freeze({ sources: Object.freeze(sources), assets: Object.freeze(assets) });
}

function nativeRequest(
  captured: SavedWorkspaceRevisionV2,
  accepted: NativeAcceptedSnapshotV2,
  acknowledgement: ProjectContentAcknowledgementV2,
  acknowledged: AcknowledgedContent,
  observationGap: boolean,
): NativeAuthoringRequestV2 {
  const proof = currentObservationProof(captured);
  if (proof === null) throw new TypeError("captured workspace has no exact observation cursor");
  const same = sameWorkspace(captured.ref, acknowledgement.workspace);
  if (
    !same &&
    (captured.ref.attachmentId !== acknowledgement.workspace.attachmentId ||
      (observationGap
        ? captured.ref.bindingIncarnation < acknowledgement.workspace.bindingIncarnation ||
          (captured.ref.bindingIncarnation === acknowledgement.workspace.bindingIncarnation &&
            captured.ref.generation <= acknowledgement.workspace.generation)
        : captured.ref.bindingIncarnation !== acknowledgement.workspace.bindingIncarnation ||
          captured.ref.generation <= acknowledgement.workspace.generation))
  ) {
    throw new TypeError("captured workspace does not continue its acknowledgement");
  }
  if (same && observationGap) {
    throw new TypeError("observation gap does not identify a fresh workspace revision");
  }
  return Object.freeze({
    kind: "native-reconciliation",
    workspaceRevision: captured,
    candidateKey: ownCandidateKey(captured.ref, accepted),
    contentAcknowledgement: acknowledgement,
    acknowledgedSources: acknowledged.sources,
    acknowledgedAssets: acknowledged.assets,
    sourceObservation: Object.freeze({
      kind: observationGap
        ? "observation-gap"
        : same
          ? "unchanged-since-acknowledgement"
          : "newer-saved-revision",
      workspace: Object.freeze({ ...captured.ref }),
      acknowledgementRevision: Object.freeze({ ...acknowledgement.workspace }),
      proof,
    }),
    derivationContext: accepted.derivationContext,
  });
}

async function acknowledgementFor(
  dependencies: NativeWorkspaceBindingDependenciesV2,
  captured: SavedWorkspaceRevisionV2,
  head: ProjectContentAcknowledgementV2["head"],
  prior: ProjectContentAcknowledgementV2 | null,
  work: MutableAcknowledgementWork,
  reusePriorBlobs: boolean,
): Promise<ProjectContentAcknowledgementV2> {
  const proof = currentObservationProof(captured);
  if (proof === null) throw new TypeError("captured workspace has no exact observation cursor");
  const priorSources = new Map(prior?.sources.map((source) => [source.canonicalPath, source]));
  const priorAssets = new Map(prior?.assets.map((asset) => [asset.path, asset]));
  const sources = [];
  for (const source of captured.sources) {
    const previous = priorSources.get(source.canonicalPath);
    let blobRef: string;
    // An unchanged source keeps the prior acknowledgement's blob; the advance re-reads every blob.
    if (reusePriorBlobs && previous?.contentHash === source.contentHash) {
      blobRef = previous.blobRef;
    } else {
      work.sourceBlobPutsStarted += 1;
      const stored = await dependencies.contentBlobs.put(source.bytes);
      work.sourceBlobPutsCompleted += 1;
      if (stored.contentHash !== source.contentHash) {
        throw new TypeError(`published source blob changed identity: ${source.canonicalPath}`);
      }
      blobRef = stored.blobRef;
    }
    sources.push(
      Object.freeze({
        canonicalPath: source.canonicalPath,
        contentHash: source.contentHash,
        blobRef,
        ...(previous?.contentHash === source.contentHash &&
        previous.origin !== undefined &&
        previous.generationTier !== undefined
          ? { origin: previous.origin, generationTier: previous.generationTier }
          : { origin: "end-user" as const, generationTier: "end-user" as const }),
      }),
    );
  }
  const assets = [];
  for (const asset of captured.assets) {
    const previous = priorAssets.get(asset.path);
    let blobRef: string;
    if (reusePriorBlobs && previous?.contentId === asset.contentId) {
      blobRef = previous.blobRef;
    } else {
      work.assetBlobPutsStarted += 1;
      blobRef = (await dependencies.contentBlobs.put(asset.bytes)).blobRef;
      work.assetBlobPutsCompleted += 1;
    }
    assets.push(
      Object.freeze({
        path: asset.path,
        contentId: asset.contentId,
        byteLength: asset.byteLength,
        mimeType: asset.mimeType,
        blobRef,
      }),
    );
  }
  return canonicalProjectContentAcknowledgement({
    revision: 2,
    attachmentId: captured.ref.attachmentId,
    workspace: captured.ref,
    head,
    sources,
    assets,
    observationProof: proof,
  });
}

/** Final native saved-workspace binding. It never writes managed workspace bytes. */
export function createNativeWorkspaceBindingV2(
  dependencies: NativeWorkspaceBindingDependenciesV2,
): NativeWorkspaceBindingV2 {
  if (dependencies.lease.roots.length === 0) {
    throw new TypeError("native workspace binding requires at least one lease root");
  }
  let closed = false;
  let paused = false;
  let started = false;
  let operationTail: Promise<void> = Promise.resolve();
  let refreshRun: Promise<NativeWorkspaceBindingStatusV2> | null = null;
  let refreshRunObservedPaused = false;
  /** The current refresh run has left the queue, so it may have captured already. */
  let refreshRunBegan = false;
  /** Whether the current refresh run, read when it begins, reconciles only changed content. */
  let refreshRunChangedOnly = false;
  /** A refresh joined the running one after it began: the folder is assessed again after it. */
  let refreshAgain: false | "changed-only" | "full" = false;
  /** A refusal vendored its URL imports: the folder is assessed again after this refresh. */
  let refreshAfterVendoring = false;
  /** An installation acknowledged its head below a newer save: the folder is assessed on that head. */
  let refreshAfterInstallation = false;
  let detachRun: Promise<NativeWorkspaceBindingStatusV2> | null = null;
  let closingStatus: NativeWorkspaceBindingStatusV2 | null = null;
  let pending: PendingConfirmation | null = null;
  let retainedProspectiveAcknowledgement: ProjectContentAcknowledgementV2 | null = null;
  let retainedAcknowledgedContent: RetainedAcknowledgedContent | null = null;
  let retainedCaptured: SavedWorkspaceRevisionV2 | null = null;
  let retainedCaptureHasContinuity = false;
  let retainedRecoveredWorkspace: WorkspaceRevisionRefV2 | null = null;
  let retainedInstallRecovery: NativeAuthoringRequestV2 | null = null;
  let pendingInstallationWitness: PendingInstallationWitness | null = null;
  let retainedVerifiedSynchronization: RetainedVerifiedSynchronization | null = null;
  /**
   * The folder this binding's last installation left and the head it installed, until an
   * acknowledgement lands.
   */
  let lastInstallation: {
    readonly workspace: WorkspaceRevisionRefV2;
    readonly revision: SavedWorkspaceRevisionV2;
    readonly head: ProjectContentAcknowledgementV2["head"];
  } | null = null;
  /**
   * An installation started writing and its result was not recaptured: the folder's content is
   * known again only once an acknowledgement lands.
   */
  let unrecapturedWrite: { readonly path: string } | null = null;
  /**
   * The newest content the binding knows the folder holds: its last installation while that head is
   * later than the durable acknowledgement's, otherwise the acknowledged content; none after a write
   * that was not recaptured. Older content in the folder is a save (a user's undo or revert).
   */
  const newestKnownContent = (
    acknowledged: ProjectContentAcknowledgementV2 | null,
  ): {
    readonly workspace: WorkspaceRevisionRefV2;
    readonly head: ProjectContentAcknowledgementV2["head"];
  } | null =>
    unrecapturedWrite !== null
      ? null
      : lastInstallation !== null &&
          (acknowledged === null || earlierHead(acknowledged.head, lastInstallation.head))
        ? lastInstallation
        : acknowledged;
  const listeners = new Set<(status: NativeWorkspaceBindingStatusV2) => void>();
  let current: NativeWorkspaceBindingStatusV2 = Object.freeze({
    phase: "attaching",
    workspace: null,
    accepted: null,
    acknowledgement: null,
    candidateKey: null,
    confirmation: null,
    coldReason: null,
    diagnostics: Object.freeze([]),
    work: freezeAttemptWork(emptyAttemptWork()),
  });

  const publish = (status: NativeWorkspaceBindingStatusV2): NativeWorkspaceBindingStatusV2 => {
    if (closed) {
      const fenced = Object.freeze({
        ...status,
        phase: "detached" as const,
        confirmation: null,
      });
      if (
        status.phase !== "detached" ||
        status.diagnostics.length > 0 ||
        status.work.capture.length > 0 ||
        status.work.authoring.length > 0 ||
        status.work.acknowledgement.length > 0 ||
        status.work.recovery.length > 0
      )
        closingStatus = fenced;
      return fenced;
    }
    current = Object.freeze(
      paused && status.phase !== "paused" && status.phase !== "detached"
        ? { ...status, phase: "paused" as const }
        : status,
    );
    for (const listener of listeners) {
      try {
        listener(current);
      } catch {
        /* status observers have no binding authority */
      }
    }
    return current;
  };

  const acceptedStatus = (
    value: NativeAcceptedSnapshotV2 | NativeWorkspaceBindingStatusV2["accepted"],
  ) =>
    value === null
      ? null
      : Object.freeze({
          acceptedRevisionId:
            "accepted" in value ? value.accepted.acceptedRevisionId : value.acceptedRevisionId,
          acceptedRecordId:
            "accepted" in value ? value.accepted.acceptedRecordId : value.acceptedRecordId,
          head: Object.freeze({ ...("accepted" in value ? value.accepted.head : value.head) }),
        });

  const finish = (input: Omit<NativeWorkspaceBindingStatusV2, "work">, work: MutableAttemptWork) =>
    publish({ ...input, work: freezeAttemptWork(work) });

  const terminal = (
    phase: NativeWorkspaceBindingStatusV2["phase"],
    work: MutableAttemptWork,
    input: {
      readonly workspace?: WorkspaceRevisionRefV2 | null;
      readonly accepted?: NativeAcceptedSnapshotV2 | NativeWorkspaceBindingStatusV2["accepted"];
      readonly acknowledgement?: ProjectContentAcknowledgementV2 | null;
      readonly candidateKey?: CandidateKey | null;
      readonly diagnostics?: readonly unknown[];
      readonly coldReason?: NativeWorkspaceBindingStatusV2["coldReason"];
    } = {},
  ) =>
    finish(
      {
        phase,
        workspace: input.workspace === undefined ? current.workspace : input.workspace,
        accepted: input.accepted === undefined ? current.accepted : acceptedStatus(input.accepted),
        acknowledgement:
          input.acknowledgement === undefined ? current.acknowledgement : input.acknowledgement,
        candidateKey: input.candidateKey ?? null,
        confirmation: null,
        coldReason: input.coldReason ?? null,
        diagnostics: Object.freeze((input.diagnostics ?? []).filter((row) => !isCancelledRow(row))),
      },
      work,
    );

  const releaseExactCandidate = async (
    candidate: ProjectAuthoringCandidateV2,
    work: MutableAttemptWork,
  ): Promise<readonly unknown[]> => {
    try {
      const released = await abandonProjectAuthoringAttemptV1(dependencies.authoring, candidate);
      work.authoring.push(released.work);
      return released.kind === "held"
        ? Object.freeze([
            ...(released.diagnostics ?? [
              new TypeError("native authoring candidate cleanup was held"),
            ]),
          ])
        : Object.freeze([]);
    } catch (error) {
      return Object.freeze([error]);
    }
  };

  type SynchronizationEvidence =
    | {
        readonly kind: "current";
        readonly accepted: NativeAcceptedSnapshotV2;
        readonly diagnostics: readonly unknown[];
      }
    | {
        readonly kind: "not-synchronized" | "cancelled" | "held";
        readonly accepted: NativeAcceptedSnapshotV2 | null;
        readonly diagnostics: readonly unknown[];
        /**
         * The exact acknowledgement held and only the folder changed after it: a newer save,
         * which native authoring observes. Never set beside any other mismatch.
         */
        readonly workspaceAdvanced?: true;
      };

  const readSynchronizationEvidence = async (
    captured: SavedWorkspaceRevisionV2,
    expectedAccepted: NativeAcceptedSnapshotV2 | null,
    acknowledgement: ProjectContentAcknowledgementV2,
    work: MutableAttemptWork,
    signal: AbortSignal,
    acceptedReadLabel: string,
  ): Promise<SynchronizationEvidence> => {
    let before: NativeAcceptedSnapshotV2;
    try {
      const value = await dependencies.acceptedSnapshot();
      if (value === null) throw new TypeError(`accepted project disappeared ${acceptedReadLabel}`);
      before = ownAcceptedSnapshot(value);
    } catch (error) {
      return Object.freeze({
        kind: "held",
        accepted: expectedAccepted,
        diagnostics: Object.freeze([error]),
      });
    }

    const mismatches: unknown[] = [];
    if (
      expectedAccepted !== null &&
      (before.accepted.acceptedRevisionId !== expectedAccepted.accepted.acceptedRevisionId ||
        before.accepted.acceptedRecordId !== expectedAccepted.accepted.acceptedRecordId ||
        !sameHead(before.accepted.head, expectedAccepted.accepted.head))
    ) {
      mismatches.push(new TypeError(`accepted head advanced ${acceptedReadLabel}`));
    }
    if (
      acknowledgement.attachmentId !== dependencies.lease.attachmentId ||
      !sameWorkspace(acknowledgement.workspace, captured.ref) ||
      !sameHead(acknowledgement.head, before.accepted.head)
    ) {
      mismatches.push(
        new TypeError(
          "durable acknowledgement is not exact for the captured workspace and accepted head",
        ),
      );
    }

    let verification: Awaited<ReturnType<NativeWorkspaceSnapshotterV2["verifyCurrent"]>>;
    try {
      verification = await dependencies.snapshotter.verifyCurrent(captured, signal);
      work.capture.push(verification.work);
    } catch (error) {
      return Object.freeze({
        kind: "held",
        accepted: before,
        diagnostics: Object.freeze([...mismatches, error]),
      });
    }
    if (verification.outcome.kind === "cancelled") {
      return Object.freeze({
        kind: "cancelled",
        accepted: before,
        diagnostics: Object.freeze([verification.outcome, ...mismatches]),
      });
    }
    if (verification.outcome.kind !== "current" && verification.outcome.kind !== "changed") {
      return Object.freeze({
        kind: "held",
        accepted: before,
        diagnostics: Object.freeze(
          "diagnostics" in verification.outcome
            ? [...verification.outcome.diagnostics, ...mismatches]
            : [verification.outcome, ...mismatches],
        ),
      });
    }
    const exactBeforeChange = mismatches.length === 0;
    if (verification.outcome.kind === "changed") {
      mismatches.push(
        new TypeError("native workspace changed during synchronization verification"),
      );
    }

    let after: NativeAcceptedSnapshotV2;
    try {
      const value = await dependencies.acceptedSnapshot();
      if (value === null) {
        throw new TypeError("accepted project disappeared after workspace verification");
      }
      after = ownAcceptedSnapshot(value);
    } catch (error) {
      return Object.freeze({
        kind: "held",
        accepted: before,
        diagnostics: Object.freeze([...mismatches, error]),
      });
    }
    if (
      after.accepted.acceptedRevisionId !== before.accepted.acceptedRevisionId ||
      after.accepted.acceptedRecordId !== before.accepted.acceptedRecordId ||
      !sameHead(after.accepted.head, before.accepted.head)
    ) {
      mismatches.push(new TypeError("accepted head advanced during workspace verification"));
    }
    if (mismatches.length === 0) {
      return Object.freeze({ kind: "current", accepted: after, diagnostics: Object.freeze([]) });
    }
    const workspaceAdvanced =
      exactBeforeChange && mismatches.length === 1 && verification.outcome.kind === "changed";
    return Object.freeze({
      kind: "not-synchronized",
      accepted: after,
      diagnostics: Object.freeze(mismatches),
      ...(workspaceAdvanced ? { workspaceAdvanced: true as const } : {}),
    });
  };

  const settleSynchronization = (
    evidence: SynchronizationEvidence,
    captured: SavedWorkspaceRevisionV2,
    accepted: NativeAcceptedSnapshotV2,
    acknowledgement: ProjectContentAcknowledgementV2,
    work: MutableAttemptWork,
    trailingDiagnostics: readonly unknown[],
    /** Reports a verified synchronization, or an exact acknowledgement a newer save superseded. */
    onSettlement?: (outcome: "verified" | "workspace-advanced") => void,
    /** Non-blocking rows reported beside a settled status; never a hold. */
    informationalDiagnostics: readonly unknown[] = [],
  ): NativeWorkspaceBindingStatusV2 => {
    if (evidence.kind !== "current") {
      if (evidence.kind === "not-synchronized") retainedVerifiedSynchronization = null;
      // A newer save superseded the exact acknowledgement: native authoring observes it. Its
      // only mismatch row is the folder change, which is no fault and is not reported.
      const workspaceAdvanced =
        evidence.workspaceAdvanced === true && trailingDiagnostics.length === 0;
      if (workspaceAdvanced) onSettlement?.("workspace-advanced");
      return terminal(
        evidence.kind === "cancelled"
          ? "cancelled"
          : evidence.kind === "not-synchronized"
            ? "acknowledgement-required"
            : "held",
        work,
        {
          workspace: captured.ref,
          accepted: evidence.accepted ?? accepted,
          acknowledgement,
          diagnostics: [
            ...(workspaceAdvanced ? [] : evidence.diagnostics),
            ...trailingDiagnostics,
            ...informationalDiagnostics,
          ],
        },
      );
    }
    if (trailingDiagnostics.length === 0) {
      retainedVerifiedSynchronization = Object.freeze({
        acceptedRevisionId: evidence.accepted.accepted.acceptedRevisionId,
        acceptedRecordId: evidence.accepted.accepted.acceptedRecordId,
        workspace: Object.freeze({ ...captured.ref }),
      });
      onSettlement?.("verified");
    }
    return terminal(trailingDiagnostics.length === 0 ? "synchronized" : "held", work, {
      workspace: captured.ref,
      accepted: evidence.accepted,
      acknowledgement,
      diagnostics: [...trailingDiagnostics, ...informationalDiagnostics],
    });
  };

  const verifyAcknowledgedSynchronization = async (
    captured: SavedWorkspaceRevisionV2,
    accepted: NativeAcceptedSnapshotV2,
    acknowledgement: ProjectContentAcknowledgementV2,
    work: MutableAttemptWork,
    signal: AbortSignal,
    trailingDiagnostics: readonly unknown[],
    acceptedReadLabel: string,
    onSettlement?: (outcome: "verified" | "workspace-advanced") => void,
    informationalDiagnostics: readonly unknown[] = [],
  ): Promise<NativeWorkspaceBindingStatusV2> =>
    settleSynchronization(
      await readSynchronizationEvidence(
        captured,
        accepted,
        acknowledgement,
        work,
        signal,
        acceptedReadLabel,
      ),
      captured,
      accepted,
      acknowledgement,
      work,
      trailingDiagnostics,
      onSettlement,
      informationalDiagnostics,
    );

  const settleAcknowledgement = async (
    captured: SavedWorkspaceRevisionV2,
    head: ProjectContentAcknowledgementV2["head"],
    expected: ProjectContentAcknowledgementV2 | null,
    accepted: NativeAcceptedSnapshotV2,
    work: MutableAttemptWork,
    acknowledgementWork: MutableAcknowledgementWork,
    signal: AbortSignal,
    trailingDiagnostics: readonly unknown[] = [],
    onSettlement?: (outcome: "verified" | "workspace-advanced") => void,
    informationalDiagnostics: readonly unknown[] = [],
  ): Promise<NativeWorkspaceBindingStatusV2> => {
    let next = retainedProspectiveAcknowledgement;
    let advanced: Awaited<ReturnType<typeof dependencies.acknowledgements.advance>>;
    try {
      if (
        next === null ||
        !sameWorkspace(next.workspace, captured.ref) ||
        !sameHead(next.head, head)
      ) {
        next = await acknowledgementFor(
          dependencies,
          captured,
          head,
          expected,
          acknowledgementWork,
          true,
        );
        retainedProspectiveAcknowledgement = next;
      }
      acknowledgementWork.advancesStarted += 1;
      workCount("native-binding.acknowledgement.advances");
      advanced = await dependencies.acknowledgements.advance(expected, next);
      acknowledgementWork.advancesCompleted += 1;
      if (advanced.kind === "unreadable-content") {
        // A reused blob may have been lost since the prior acknowledgement; publish every blob again.
        next = await acknowledgementFor(
          dependencies,
          captured,
          head,
          expected,
          acknowledgementWork,
          false,
        );
        retainedProspectiveAcknowledgement = next;
        acknowledgementWork.advancesStarted += 1;
        workCount("native-binding.acknowledgement.advances");
        advanced = await dependencies.acknowledgements.advance(expected, next);
        acknowledgementWork.advancesCompleted += 1;
      }
    } finally {
      work.acknowledgement.push(Object.freeze({ ...acknowledgementWork }));
    }
    if (advanced.kind !== "advanced") {
      return terminal("acknowledgement-required", work, {
        workspace: captured.ref,
        accepted,
        acknowledgement: expected,
        diagnostics: [advanced, ...trailingDiagnostics, ...informationalDiagnostics],
      });
    }
    retainedProspectiveAcknowledgement = null;
    retainedAcknowledgedContent = capturedAcknowledgedContent(next, captured);
    lastInstallation = null;
    unrecapturedWrite = null;
    return verifyAcknowledgedSynchronization(
      captured,
      accepted,
      next,
      work,
      signal,
      trailingDiagnostics,
      "after acknowledgement",
      onSettlement,
      informationalDiagnostics,
    );
  };

  const afterCommit = async (
    committed: ProjectAuthoringCommitAttemptV2,
    candidate: ProjectAuthoringCandidateV2,
    captured: SavedWorkspaceRevisionV2,
    basis: NativeAcceptedSnapshotV2,
    acknowledgement: ProjectContentAcknowledgementV2,
    work: MutableAttemptWork,
    acknowledgementWork: MutableAcknowledgementWork,
    signal: AbortSignal,
  ): Promise<NativeWorkspaceBindingStatusV2> => {
    work.authoring.push(committed.work);
    if (committed.kind !== "accepted" && committed.kind !== "held-after-commit") {
      return terminal(
        committed.kind === "stale"
          ? "stale"
          : committed.kind === "cancelled"
            ? "cancelled"
            : committed.kind === "cold-required"
              ? "cold-required"
              : committed.kind === "refused"
                ? "refused"
                : "held",
        work,
        {
          workspace: captured.ref,
          accepted: basis,
          acknowledgement,
          diagnostics: "diagnostics" in committed ? committed.diagnostics : [committed],
          coldReason: committed.kind === "cold-required" ? committed.reason : null,
        },
      );
    }
    const acceptedRecord =
      committed.kind === "accepted" ? committed.accepted : committed.accepted.accepted;
    const trailingDiagnostics = committed.kind === "held-after-commit" ? committed.diagnostics : [];
    // The change is in accepted history from here on. With confirmations off
    // these rows are the only report that the gate found a widening, so every
    // return below carries them; dropping them on an ordinary arm such as
    // install-required would land an authority widening reported nowhere.
    const admissionReasons = admissionReasonDiagnosticsV1(candidate.gate.assessment.diagnostics);
    let currentAccepted: NativeAcceptedSnapshotV2 | null;
    try {
      currentAccepted = await dependencies.acceptedSnapshot();
    } catch (error) {
      return terminal("held", work, {
        workspace: captured.ref,
        accepted: acceptedRecord,
        acknowledgement,
        diagnostics: [error, acceptedRecord, ...trailingDiagnostics, ...admissionReasons],
      });
    }
    if (
      currentAccepted === null ||
      currentAccepted.accepted.acceptedRevisionId !== acceptedRecord.acceptedRevisionId ||
      currentAccepted.accepted.acceptedRecordId !== acceptedRecord.acceptedRecordId
    ) {
      return terminal("held", work, {
        workspace: captured.ref,
        accepted: acceptedRecord,
        acknowledgement,
        diagnostics: [
          new TypeError("accepted snapshot did not retain the exact native commit"),
          acceptedRecord,
          ...trailingDiagnostics,
          ...admissionReasons,
        ],
      });
    }
    let exactAccepted: NativeAcceptedSnapshotV2;
    try {
      exactAccepted = ownAcceptedSnapshot(currentAccepted);
    } catch (error) {
      return terminal("held", work, {
        workspace: captured.ref,
        accepted: acceptedRecord,
        acknowledgement,
        diagnostics: [error, acceptedRecord, ...trailingDiagnostics, ...admissionReasons],
      });
    }
    if (
      candidate.nativeContent === undefined ||
      !sameWorkspace(candidate.nativeContent.workspace, captured.ref)
    ) {
      return terminal("held", work, {
        workspace: captured.ref,
        accepted: exactAccepted,
        acknowledgement,
        diagnostics: [
          new TypeError("native commit lacks exact captured-content correspondence"),
          ...trailingDiagnostics,
          ...admissionReasons,
        ],
      });
    }
    if (candidate.nativeContent.disposition === "install-required") {
      retainedProspectiveAcknowledgement = null;
      return terminal("acknowledgement-required", work, {
        workspace: captured.ref,
        accepted: exactAccepted,
        acknowledgement,
        diagnostics: [
          Object.freeze({
            kind: "native-install-required" as const,
            expectedWorkspaceRevision: Object.freeze({ ...captured.ref }),
            // Workspace files whose accepted bytes Karst repaired or
            // reprinted; installation replaces the saved bytes at these paths.
            ...(candidate.rewrittenPaths === undefined
              ? {}
              : { rewrittenPaths: candidate.rewrittenPaths }),
          }),
          ...trailingDiagnostics,
          ...admissionReasons,
        ],
      });
    }
    // The record is accepted: observers see it before the folder acknowledgement settles, so
    // delivery starts at acceptance. The phase stays in progress and claims no synchronization;
    // the source step of that delivery queues behind this settlement.
    finish(
      {
        phase: "assessing",
        workspace: captured.ref,
        accepted: acceptedStatus(exactAccepted),
        acknowledgement,
        candidateKey: null,
        confirmation: null,
        coldReason: null,
        diagnostics: Object.freeze([]),
      },
      work,
    );
    try {
      return await settleAcknowledgement(
        captured,
        acceptedRecord.head,
        acknowledgement,
        exactAccepted,
        work,
        acknowledgementWork,
        signal,
        trailingDiagnostics,
        undefined,
        admissionReasons,
      );
    } catch (error) {
      return terminal("held", work, {
        workspace: captured.ref,
        accepted: exactAccepted,
        acknowledgement,
        diagnostics: [...trailingDiagnostics, error, ...admissionReasons],
      });
    } finally {
      workMark("native-binding.acknowledgement-settled", {
        acceptedRecordId: exactAccepted.accepted.acceptedRecordId,
      });
    }
  };

  /**
   * A saved edit refused because the vendor lock lacks its URL imports
   * (KST_URL_IMPORT_NOT_VENDORED) vendors them as a dependency change. Vendored, the refusal reports KST_URL_IMPORTS_NOW_VENDORED in their
   * place and the folder is assessed again on the new head; a failure reports KST_URL_VENDORING_FAILED instead.
   */
  const vendoredDiagnostics = async (
    diagnostics: readonly unknown[],
  ): Promise<readonly unknown[]> => {
    const vendor = dependencies.vendorUrlImports;
    const urlsOf = (row: unknown): readonly string[] | undefined => {
      const value = row as {
        readonly code?: unknown;
        readonly repair?: { readonly params?: { readonly urls?: unknown } };
      };
      const urls =
        value?.code === "KST_URL_IMPORT_NOT_VENDORED" ? value.repair?.params?.urls : undefined;
      return Array.isArray(urls) && urls.every((url) => typeof url === "string")
        ? (urls as readonly string[])
        : undefined;
    };
    const urls = [...new Set(diagnostics.flatMap((row) => urlsOf(row) ?? []))].sort();
    if (vendor === undefined || urls.length === 0) return diagnostics;
    const vendored = await vendor(urls);
    if (vendored.kind === "vendored") refreshAfterVendoring = true;
    return Object.freeze([
      ...diagnostics.filter((row) => urlsOf(row) === undefined),
      ...vendored.diagnostics,
    ]);
  };

  const assessAndMaybeCommit = async (
    request: NativeAuthoringRequestV2,
    captured: SavedWorkspaceRevisionV2,
    accepted: NativeAcceptedSnapshotV2,
    acknowledgement: ProjectContentAcknowledgementV2,
    work: MutableAttemptWork,
    acknowledgementWork: MutableAcknowledgementWork,
    signal: AbortSignal,
    /** Whether the refresh captures again for a save that superseded `captured`. */
    recaptureNewerSave: (
      superseded: WorkspaceRevisionRefV2,
      end: () => NativeWorkspaceBindingStatusV2,
    ) => boolean,
  ): Promise<NativeWorkspaceBindingStatusV2 | "workspace-advanced"> => {
    let assessed: ProjectAuthoringAssessmentAttemptV2 = await dependencies.authoring.assess(
      request,
      signal,
    );
    work.authoring.push(assessed.work);
    editStage("assessed");
    if (assessed.kind === "cold-required") {
      const recovered = await dependencies.recovery.recoverNative(
        {
          request,
          reason: assessed.reason,
        },
        signal,
      );
      work.recovery.push(recovered.work);
      if (recovered.outcome.kind !== "recovered") {
        return terminal(
          recovered.outcome.kind === "cancelled"
            ? "cancelled"
            : recovered.outcome.kind === "stale"
              ? "stale"
              : recovered.outcome.kind === "refused"
                ? "refused"
                : "held",
          work,
          {
            workspace: captured.ref,
            accepted,
            acknowledgement,
            diagnostics:
              "diagnostics" in recovered.outcome
                ? recovered.outcome.diagnostics
                : [recovered.outcome],
            coldReason: assessed.reason,
          },
        );
      }
      assessed = await dependencies.authoring.assess(request, signal);
      work.authoring.push(assessed.work);
    }
    if (assessed.kind !== "ready" && assessed.kind !== "confirmation-required") {
      // A gate refusal reports the gate assessment's coded rows, not the attempt that holds them.
      // A stale or cancelled basis without rows is transient: the folder is assessed again, and
      // nothing is held.
      const diagnostics: readonly unknown[] =
        "diagnostics" in assessed
          ? assessed.diagnostics
          : "assessment" in assessed
            ? assessed.assessment.assessment.diagnostics
            : assessed.kind === "stale" || assessed.kind === "cancelled"
              ? []
              : [assessed];
      return terminal(
        assessed.kind === "cold-required"
          ? "cold-required"
          : assessed.kind === "stale"
            ? "stale"
            : assessed.kind === "cancelled"
              ? "cancelled"
              : assessed.kind === "refused"
                ? "refused"
                : "held",
        work,
        {
          workspace: captured.ref,
          accepted,
          acknowledgement,
          diagnostics:
            assessed.kind === "refused" ? await vendoredDiagnostics(diagnostics) : diagnostics,
          coldReason: assessed.kind === "cold-required" ? assessed.reason : null,
        },
      );
    }
    if (assessed.kind === "confirmation-required") {
      pending = Object.freeze({
        candidate: assessed.candidate,
        request,
        captured,
        accepted,
        acknowledgement,
      });
      return finish(
        {
          phase: "awaiting-confirmation",
          workspace: captured.ref,
          accepted: acceptedStatus(accepted),
          acknowledgement,
          candidateKey: request.candidateKey,
          confirmation: Object.freeze({
            assessmentId: assessed.candidate.gate.assessment.assessmentId,
          }),
          coldReason: null,
          diagnostics: Object.freeze([]),
        },
        work,
      );
    }
    let verification: Awaited<ReturnType<NativeWorkspaceSnapshotterV2["verifyCurrent"]>>;
    try {
      verification = await dependencies.snapshotter.verifyCurrent(captured, signal);
      work.capture.push(verification.work);
    } catch (error) {
      const cleanupDiagnostics = await releaseExactCandidate(assessed.candidate, work);
      return terminal("held", work, {
        workspace: captured.ref,
        accepted,
        acknowledgement,
        diagnostics: [error, ...cleanupDiagnostics],
      });
    }
    if (verification.outcome.kind !== "current") {
      const diagnostics =
        "diagnostics" in verification.outcome
          ? verification.outcome.diagnostics
          : [verification.outcome];
      const cleanupDiagnostics = await releaseExactCandidate(assessed.candidate, work);
      if (verification.outcome.kind === "changed" && cleanupDiagnostics.length === 0) {
        // A save landed before the commit: this candidate is stale, and the newer save is
        // reconciled instead. It is no fault and carries no diagnostic.
        const end = () =>
          terminal("stale", work, { workspace: captured.ref, accepted, acknowledgement });
        return recaptureNewerSave(captured.ref, end) ? "workspace-advanced" : end();
      }
      return terminal(
        cleanupDiagnostics.length > 0
          ? "held"
          : verification.outcome.kind === "cancelled"
            ? "cancelled"
            : verification.outcome.kind === "changed"
              ? "stale"
              : "held",
        work,
        {
          workspace: captured.ref,
          accepted,
          acknowledgement,
          diagnostics: [...diagnostics, ...cleanupDiagnostics],
        },
      );
    }
    editStage("verified");
    // The binding commits only folder saves: Karst's own writes reach the folder installed.
    const committed = await dependencies.authoring.commit(
      assessed.candidate,
      undefined,
      signal,
      "folder",
    );
    editStage("committed");
    return afterCommit(
      committed,
      assessed.candidate,
      captured,
      accepted,
      acknowledgement,
      work,
      acknowledgementWork,
      signal,
    );
  };

  const runRefresh = async (
    signal: AbortSignal,
    changedOnly = false,
  ): Promise<NativeWorkspaceBindingStatusV2> => {
    const work = emptyAttemptWork();
    let acknowledgementWork = emptyAcknowledgementWork("load-acknowledged-input");
    let acknowledgementRowsBefore = 0;
    /** The capture a newer save superseded during this refresh. */
    let supersededCapture: WorkspaceRevisionRefV2 | null = null;
    /** How the superseded pass ends when its recapture cannot proceed. */
    let supersededEnd: (() => NativeWorkspaceBindingStatusV2) | null = null;
    // A save that superseded a capture is captured again and reconciled in this run. A
    // recapture of the same revision cannot be newer; a binding paused or closed meanwhile
    // never authors.
    const recaptureNewerSave = (
      superseded: WorkspaceRevisionRefV2,
      end: () => NativeWorkspaceBindingStatusV2,
    ): boolean => {
      if (
        paused ||
        closed ||
        (supersededCapture !== null && sameWorkspace(supersededCapture, superseded))
      ) {
        return false;
      }
      supersededCapture = superseded;
      supersededEnd = end;
      retainedVerifiedSynchronization = null;
      return true;
    };
    /** A recapture stops, without a diagnostic, once the binding is paused or closed. */
    const haltedRecapture = (): NativeWorkspaceBindingStatusV2 | null =>
      supersededEnd !== null && (paused || closed) ? supersededEnd() : null;
    let observedWorkspace: WorkspaceRevisionRefV2 | null = null;
    let observedAccepted: NativeAcceptedSnapshotV2 | null = null;
    let observedAcknowledgement: ProjectContentAcknowledgementV2 | null = null;
    if (closed) return terminal("detached", work);
    if (paused) {
      // Observe external saves without replacing the capture that fences accepted installation.
      // Identical bytes keep that exact pair; watcher noise must not manufacture a conflict.
      try {
        const attempt = await dependencies.snapshotter.captureSavedRevision(signal);
        work.capture.push(attempt.work);
        const outcome = attempt.outcome;
        if (outcome.kind !== "captured" && outcome.kind !== "observation-gap") {
          return terminal("paused", work, {
            workspace: null,
            diagnostics: "diagnostics" in outcome ? outcome.diagnostics : [outcome],
          });
        }
        const observed = outcome.kind === "captured" ? outcome.revision.ref : outcome.current.ref;
        if (
          observed.attachmentId !== dependencies.lease.attachmentId ||
          observed.bindingIncarnation !== dependencies.lease.bindingIncarnation
        ) {
          throw new TypeError("captured workspace does not belong to the active lease");
        }
        const retained = retainedCaptured?.ref;
        const unchanged =
          retained !== undefined &&
          observed.attachmentId === retained.attachmentId &&
          observed.bindingIncarnation === retained.bindingIncarnation &&
          observed.contentId === retained.contentId;
        return terminal("paused", work, { workspace: unchanged ? retained : observed });
      } catch (error) {
        return terminal("paused", work, { workspace: null, diagnostics: [error] });
      }
    }
    // A changed-only refresh looks only for a write the watcher dropped. While the status is a
    // verdict on the last capture and the folder still verifies equal to it, nothing is
    // reconciled and a pending confirmation stays selected; otherwise the folder is reconciled.
    const settled = retainedCaptured;
    if (
      changedOnly &&
      settled !== null &&
      current.workspace !== null &&
      sameWorkspace(current.workspace, settled.ref) &&
      SETTLED_ON_CAPTURE.has(current.phase)
    ) {
      let unchanged = false;
      try {
        const verified = await dependencies.snapshotter.verifyCurrent(settled, signal);
        work.capture.push(verified.work);
        unchanged = verified.outcome.kind === "current";
      } catch {
        // An unverified folder is reconciled.
      }
      if (closed) return terminal("detached", work);
      if (unchanged) return current;
    }
    const superseded = pending;
    pending = null;
    if (superseded !== null) {
      const cleanupDiagnostics = await releaseExactCandidate(superseded.candidate, work);
      if (cleanupDiagnostics.length > 0) {
        return terminal("held", work, {
          workspace: superseded.captured.ref,
          accepted: superseded.accepted,
          acknowledgement: superseded.acknowledgement,
          diagnostics: cleanupDiagnostics,
        });
      }
    }
    const previous = current;
    publish({
      ...current,
      phase: "assessing",
      diagnostics: Object.freeze([]),
      work: freezeAttemptWork(work),
    });
    try {
      for (;;) {
        const haltedBeforeCapture = haltedRecapture();
        if (haltedBeforeCapture !== null) return haltedBeforeCapture;
        acknowledgementWork = emptyAcknowledgementWork("load-acknowledged-input");
        acknowledgementRowsBefore = work.acknowledgement.length;
        const capturedAttempt = await dependencies.snapshotter.captureSavedRevision(signal);
        work.capture.push(capturedAttempt.work);
        const capturedOutcome = capturedAttempt.outcome;
        if (capturedOutcome.kind !== "captured" && capturedOutcome.kind !== "observation-gap") {
          return terminal(capturedOutcome.kind === "cancelled" ? "cancelled" : "held", work, {
            diagnostics:
              "diagnostics" in capturedOutcome ? capturedOutcome.diagnostics : [capturedOutcome],
          });
        }
        const captured =
          capturedOutcome.kind === "captured" ? capturedOutcome.revision : capturedOutcome.current;
        observedWorkspace = captured.ref;
        editStage("captured");
        if (
          captured.ref.attachmentId !== dependencies.lease.attachmentId ||
          captured.ref.bindingIncarnation !== dependencies.lease.bindingIncarnation
        ) {
          return terminal("held", work, {
            workspace: captured.ref,
            diagnostics: [new TypeError("captured workspace does not belong to the active lease")],
          });
        }
        if (
          pendingInstallationWitness !== null &&
          !sameWorkspace(pendingInstallationWitness.captured.ref, captured.ref)
        ) {
          pendingInstallationWitness = null;
        }
        if (retainedRecoveredWorkspace !== null) {
          if (
            capturedOutcome.kind === "captured" &&
            continuesRecoveredWorkspace(retainedRecoveredWorkspace, captured.ref)
          ) {
            retainedRecoveredWorkspace = captured.ref;
          } else {
            retainedRecoveredWorkspace = null;
          }
        }
        if (
          retainedInstallRecovery !== null &&
          !sameWorkspace(retainedInstallRecovery.workspaceRevision.ref, captured.ref)
        ) {
          retainedInstallRecovery = null;
        }
        retainedCaptured = captured;
        retainedCaptureHasContinuity = capturedOutcome.kind === "captured";
        const snapshotValue = await dependencies.acceptedSnapshot();
        if (snapshotValue === null) {
          return terminal("held", work, {
            workspace: captured.ref,
            diagnostics: [new TypeError("native binding requires an accepted project")],
          });
        }
        const accepted = ownAcceptedSnapshot(snapshotValue);
        observedAccepted = accepted;
        acknowledgementWork.loadsStarted += 1;
        const acknowledgementValue = await dependencies.acknowledgements.load(
          dependencies.lease.attachmentId,
        );
        acknowledgementWork.loadsCompleted += 1;
        if (acknowledgementValue === null) {
          work.acknowledgement.push(Object.freeze({ ...acknowledgementWork }));
          return terminal("cold-required", work, {
            workspace: captured.ref,
            accepted,
            acknowledgement: null,
            coldReason: "acknowledged-content-facts-missing",
          });
        }
        let acknowledgement = canonicalProjectContentAcknowledgement(acknowledgementValue);
        observedAcknowledgement = acknowledgement;
        if (acknowledgement.attachmentId !== dependencies.lease.attachmentId) {
          work.acknowledgement.push(Object.freeze({ ...acknowledgementWork }));
          return terminal("held", work, {
            workspace: captured.ref,
            accepted,
            acknowledgement,
            diagnostics: [new TypeError("loaded acknowledgement belongs to another attachment")],
          });
        }
        if (acknowledgement.workspace.bindingIncarnation > dependencies.lease.bindingIncarnation) {
          work.acknowledgement.push(Object.freeze({ ...acknowledgementWork }));
          return terminal("held", work, {
            workspace: captured.ref,
            accepted,
            acknowledgement,
            diagnostics: [futureBindingIncarnationDiagnostic],
          });
        }
        if (lastInstallation !== null && newestKnownContent(acknowledgement) === lastInstallation) {
          // This binding's last installation is newer than the acknowledgement, whose write failed:
          // acknowledge it now, so the folder is reconciled against the content it last held.
          const installedContent = lastInstallation;
          const next = await acknowledgementFor(
            dependencies,
            installedContent.revision,
            installedContent.head,
            acknowledgement,
            acknowledgementWork,
            true,
          );
          acknowledgementWork.advancesStarted += 1;
          workCount("native-binding.acknowledgement.advances");
          const advanced = await dependencies.acknowledgements.advance(acknowledgement, next);
          acknowledgementWork.advancesCompleted += 1;
          if (advanced.kind !== "advanced") {
            work.acknowledgement.push(Object.freeze({ ...acknowledgementWork }));
            return terminal("acknowledgement-required", work, {
              workspace: captured.ref,
              accepted,
              acknowledgement,
              diagnostics: [advanced],
            });
          }
          acknowledgement = next;
          observedAcknowledgement = next;
          retainedAcknowledgedContent = capturedAcknowledgedContent(
            next,
            installedContent.revision,
          );
          lastInstallation = null;
        }
        if (exactCapturedAcknowledgement(captured, accepted, acknowledgement)) {
          work.acknowledgement.push(Object.freeze({ ...acknowledgementWork }));
          const evidence = await readSynchronizationEvidence(
            captured,
            accepted,
            acknowledgement,
            work,
            signal,
            "during acknowledged refresh",
          );
          // The folder changed after its exact acknowledgement: a newer save, reconciled now
          // rather than reported.
          const settle = () =>
            settleSynchronization(evidence, captured, accepted, acknowledgement, work, []);
          if (
            evidence.kind === "not-synchronized" &&
            evidence.workspaceAdvanced === true &&
            recaptureNewerSave(captured.ref, settle)
          ) {
            continue;
          }
          return settle();
        }
        if (
          capturedOutcome.kind === "captured" &&
          captured.ref.bindingIncarnation === acknowledgement.workspace.bindingIncarnation &&
          captured.ref.generation > acknowledgement.workspace.generation &&
          captured.ref.contentId === acknowledgement.workspace.contentId &&
          sameHead(accepted.accepted.head, acknowledgement.head)
        ) {
          const proof = currentObservationProof(captured);
          if (proof === null)
            throw new TypeError("captured workspace has no exact observation cursor");
          retainedProspectiveAcknowledgement = canonicalProjectContentAcknowledgement({
            ...acknowledgement,
            workspace: captured.ref,
            observationProof: proof,
          });
          work.acknowledgement.push(Object.freeze({ ...acknowledgementWork }));
          return await settleAcknowledgement(
            captured,
            accepted.accepted.head,
            acknowledgement,
            accepted,
            work,
            emptyAcknowledgementWork("settle-acknowledgement"),
            signal,
          );
        }
        if (
          unrecapturedWrite !== null &&
          captured.ref.bindingIncarnation === acknowledgement.workspace.bindingIncarnation &&
          captured.ref.contentId === acknowledgement.workspace.contentId &&
          !sameHead(accepted.accepted.head, acknowledgement.head)
        ) {
          // An installation's write landed unconfirmed and the folder holds the acknowledged bytes
          // again: a restore by hand, or the write undone. Reconciled against the acknowledgement it
          // reads as no change, and delivery would install the head over it, so it holds for the
          // person instead. Other content is reconciled as a save below.
          work.acknowledgement.push(Object.freeze({ ...acknowledgementWork }));
          return terminal("held", work, {
            workspace: captured.ref,
            accepted,
            acknowledgement,
            diagnostics: [
              acceptedInstallationHoldDiagnostic(
                unrecapturedWrite.path,
                "partial",
                "an accepted installation wrote part of the folder unconfirmed, and the folder holds the acknowledged content again, which may be a restore to keep: edit the folder, or restore the accepted revision",
              ),
            ],
          });
        }
        if (
          capturedOutcome.kind === "captured" &&
          captured.ref.bindingIncarnation === acknowledgement.workspace.bindingIncarnation &&
          captured.ref.contentId === acknowledgement.workspace.contentId &&
          !sameHead(accepted.accepted.head, acknowledgement.head) &&
          newestKnownContent(acknowledgement) === acknowledgement
        ) {
          // The folder holds exactly the acknowledged bytes, so it carries no edit.
          // Reconciling it onto the newer head would accept a copy of that head;
          // accepted delivery writes the head and acknowledges it instead.
          work.acknowledgement.push(Object.freeze({ ...acknowledgementWork }));
          // Its installer writes only over the workspace the status names, so the status names
          // this capture. A verdict on other content, and its diagnostics, no longer hold.
          const sameContent =
            previous.workspace !== null &&
            previous.workspace.attachmentId === captured.ref.attachmentId &&
            previous.workspace.bindingIncarnation === captured.ref.bindingIncarnation &&
            previous.workspace.contentId === captured.ref.contentId;
          return publish({
            ...previous,
            ...(sameContent
              ? {}
              : {
                  phase: SETTLED_ON_CAPTURE.has(previous.phase)
                    ? "acknowledgement-required"
                    : previous.phase,
                  candidateKey: null,
                  confirmation: null,
                  coldReason: null,
                  diagnostics: Object.freeze([]),
                }),
            workspace: captured.ref,
            work: freezeAttemptWork(work),
          });
        }
        if (
          retainedProspectiveAcknowledgement !== null &&
          sameHead(retainedProspectiveAcknowledgement.head, accepted.accepted.head)
        ) {
          if (!sameWorkspace(retainedProspectiveAcknowledgement.workspace, captured.ref)) {
            const retainedWorkspace = retainedProspectiveAcknowledgement.workspace;
            const proof = currentObservationProof(captured);
            if (
              capturedOutcome.kind !== "captured" ||
              proof === null ||
              captured.ref.attachmentId !== retainedWorkspace.attachmentId ||
              captured.ref.bindingIncarnation !== retainedWorkspace.bindingIncarnation ||
              captured.ref.generation <= retainedWorkspace.generation ||
              captured.ref.contentId !== retainedWorkspace.contentId
            ) {
              retainedProspectiveAcknowledgement = null;
            } else {
              retainedProspectiveAcknowledgement = canonicalProjectContentAcknowledgement({
                ...retainedProspectiveAcknowledgement,
                workspace: captured.ref,
                observationProof: proof,
              });
            }
          }
        }
        if (
          retainedProspectiveAcknowledgement !== null &&
          sameWorkspace(retainedProspectiveAcknowledgement.workspace, captured.ref) &&
          sameHead(retainedProspectiveAcknowledgement.head, accepted.accepted.head)
        ) {
          work.acknowledgement.push(Object.freeze({ ...acknowledgementWork }));
          return await settleAcknowledgement(
            captured,
            accepted.accepted.head,
            acknowledgement,
            accepted,
            work,
            emptyAcknowledgementWork("settle-acknowledgement"),
            signal,
          );
        }
        let acknowledged: AcknowledgedContent;
        if (
          retainedAcknowledgedContent !== null &&
          sameAcknowledgedContentRows(retainedAcknowledgedContent.acknowledgement, acknowledgement)
        ) {
          acknowledged = retainedAcknowledgedContent.content;
        } else {
          acknowledged = await loadAcknowledgedContent(
            dependencies,
            acknowledgement,
            acknowledgementWork,
          );
          retainedAcknowledgedContent = Object.freeze({ acknowledgement, content: acknowledged });
        }
        work.acknowledgement.push(Object.freeze({ ...acknowledgementWork }));
        const observationGap =
          capturedOutcome.kind === "observation-gap" ||
          captured.ref.bindingIncarnation > acknowledgement.workspace.bindingIncarnation;
        const request = nativeRequest(
          captured,
          accepted,
          acknowledgement,
          acknowledged,
          observationGap,
        );
        if (observationGap) {
          const firstDiscontinuityCapture =
            captured.ref.generation === 1 &&
            (capturedOutcome.kind === "observation-gap" ||
              captured.ref.bindingIncarnation > acknowledgement.workspace.bindingIncarnation);
          if (firstDiscontinuityCapture) {
            retainedInstallRecovery = request;
          }
          const recovered = await dependencies.recovery.recoverNative(
            {
              request,
              reason: "observation-gap",
            },
            signal,
          );
          work.recovery.push(recovered.work);
          if (recovered.outcome.kind !== "recovered") {
            return terminal(
              recovered.outcome.kind === "cancelled"
                ? "cancelled"
                : recovered.outcome.kind === "stale"
                  ? "stale"
                  : recovered.outcome.kind === "refused"
                    ? "refused"
                    : "held",
              work,
              {
                workspace: captured.ref,
                accepted,
                acknowledgement,
                diagnostics:
                  "diagnostics" in recovered.outcome
                    ? recovered.outcome.diagnostics
                    : [recovered.outcome],
                coldReason: "observation-gap",
              },
            );
          }
          // Later recovery may rebuild disposable facts, but only the first
          // discontinuity capture may reauthorize a retained install intent.
          if (firstDiscontinuityCapture) {
            retainedRecoveredWorkspace = captured.ref;
            retainedInstallRecovery = null;
          }
          // Recovery proved both fact roles and their provenance. Identical saved
          // content needs only a fresh acknowledgement; a new acceptance would
          // block behind delivery of this same accepted occurrence on restart.
          if (
            sameHead(acknowledgement.head, accepted.accepted.head) &&
            captured.ref.contentId === acknowledgement.workspace.contentId
          ) {
            return await settleAcknowledgement(
              captured,
              accepted.accepted.head,
              acknowledgement,
              accepted,
              work,
              emptyAcknowledgementWork("settle-acknowledgement"),
              signal,
            );
          }
        }
        const haltedBeforeAssessment = haltedRecapture();
        if (haltedBeforeAssessment !== null) return haltedBeforeAssessment;
        const assessed = await assessAndMaybeCommit(
          request,
          captured,
          accepted,
          acknowledgement,
          work,
          emptyAcknowledgementWork("settle-acknowledgement"),
          signal,
          recaptureNewerSave,
        );
        if (assessed !== "workspace-advanced") return assessed;
      }
    } catch (error) {
      if (
        acknowledgementWork.loadsStarted > 0 &&
        work.acknowledgement.length === acknowledgementRowsBefore
      ) {
        work.acknowledgement.push(Object.freeze({ ...acknowledgementWork }));
      }
      return terminal("held", work, {
        workspace: observedWorkspace,
        accepted: observedAccepted,
        acknowledgement: observedAcknowledgement,
        diagnostics: [error],
      });
    }
  };

  const runInstallAccepted = async (
    input: {
      readonly accepted: import("./project-revision-values.js").AcceptedProjectRevisionV3;
      readonly deliveryIntent: import("./project-revision-values.js").ProjectDeliveryIntentV4;
      readonly material: AcceptedNativeInstallationMaterialV1;
      readonly installer: NativeWorkspaceContentInstallerV2;
    },
    signal: AbortSignal,
    initialTarget: NativeWorkspaceAcceptedInstallationWorkV2,
  ): Promise<NativeWorkspaceAcceptedInstallationAttemptV2> => {
    const work = emptyAttemptWork();
    const target = { ...initialTarget };
    const installerWork = emptyContentInstallationWork();
    let verifiedSynchronization = false;
    let workspaceAdvanced = false;
    const observeSettlement = (outcome: "verified" | "workspace-advanced") => {
      if (outcome === "verified") verifiedSynchronization = true;
      else workspaceAdvanced = true;
    };
    let installation: Awaited<ReturnType<NativeWorkspaceContentInstallerV2["install"]>> | null =
      null;
    const result = (status: NativeWorkspaceBindingStatusV2) =>
      Object.freeze({
        status,
        verifiedSynchronization,
        workspaceAdvanced,
        installation,
        targetWork: Object.freeze({ ...target }),
        installerWork: Object.freeze({ ...installerWork }),
      });
    const captured = retainedCaptured;
    if (captured === null) {
      return result(
        terminal("acknowledgement-required", work, {
          accepted: input.accepted,
          diagnostics: [new TypeError("accepted installation capture is unavailable")],
        }),
      );
    }
    let prepared: Awaited<ReturnType<typeof nativeWorkspaceAcceptedInstallationPlanV2>>;
    try {
      prepared = await nativeWorkspaceAcceptedInstallationPlanV2(
        {
          captured,
          material: input.material,
        },
        (operation, byteLength = 0) => {
          if (operation === "accepted-codec-started") target.acceptedCodecCallsStarted += 1;
          else if (operation === "accepted-codec-completed")
            target.acceptedCodecCallsCompleted += 1;
          else if (operation === "intent-codec-started") target.intentCodecCallsStarted += 1;
          else if (operation === "intent-codec-completed") target.intentCodecCallsCompleted += 1;
          else if (operation === "source-ownership-started") target.sourceOwnershipStarted += 1;
          else if (operation === "source-ownership-completed") target.sourceOwnershipCompleted += 1;
          else if (operation === "source-unit-owned") {
            target.sourceUnitsOwned += 1;
            target.sourceBytesOwned += byteLength;
          } else if (operation === "source-hash-started") target.sourceHashesStarted += 1;
          else if (operation === "source-hash-completed") target.sourceHashesCompleted += 1;
          else if (operation === "source-tree-started") target.sourceTreesStarted += 1;
          else if (operation === "source-tree-completed") target.sourceTreesCompleted += 1;
          else if (operation === "source-tree-blob-hash") target.sourceTreeBlobHashes += 1;
          else if (operation === "source-tree-operation") target.sourceTreeOperations += 1;
          else if (operation === "asset-ownership-started") target.assetOwnershipStarted += 1;
          else if (operation === "asset-ownership-completed") target.assetOwnershipCompleted += 1;
          else if (operation === "asset-unit-owned") {
            target.assetUnitsOwned += 1;
            target.assetBytesOwned += byteLength;
          } else if (operation === "asset-hash-started") target.assetHashesStarted += 1;
          else if (operation === "asset-hash-completed") target.assetHashesCompleted += 1;
          else if (operation === "asset-tree-started") target.assetTreesStarted += 1;
          else if (operation === "asset-tree-completed") target.assetTreesCompleted += 1;
          else if (operation === "asset-tree-node-written") target.assetTreeNodesWritten += 1;
        },
      );
    } catch (error) {
      return result(
        terminal("acknowledgement-required", work, {
          workspace: captured.ref,
          accepted: input.accepted,
          diagnostics: [error],
        }),
      );
    }
    let latest: NativeAcceptedSnapshotV2 | null;
    try {
      latest = await dependencies.acceptedSnapshot();
    } catch (error) {
      return result(
        terminal("held", work, {
          workspace: captured.ref,
          accepted: input.accepted,
          diagnostics: [error],
        }),
      );
    }
    if (
      latest === null ||
      latest.accepted.acceptedRevisionId !== prepared.plan.accepted.acceptedRevisionId ||
      latest.accepted.acceptedRecordId !== prepared.plan.accepted.acceptedRecordId ||
      !sameHead(latest.accepted.head, prepared.plan.accepted.head)
    ) {
      return result(
        terminal("stale", work, {
          workspace: captured.ref,
          accepted: latest ?? input.accepted,
        }),
      );
    }
    // A revision with the acknowledged content (a library revision keeps the accepted source) is
    // already in the acknowledged workspace revision. While the folder holds a newer save, its
    // acknowledgement moves to the new head over that revision and nothing is written: the save
    // stays on disk and native authoring reconciles it on this head, under its derivation context.
    // The durable acknowledgement is read before anything is written: one from a later binding
    // incarnation than the lease holds the installation, so nothing is installed.
    const loadWork = emptyAcknowledgementWork("load-acknowledged-input");
    let acknowledged: ProjectContentAcknowledgementV2 | null;
    try {
      loadWork.loadsStarted += 1;
      const value = await dependencies.acknowledgements.load(dependencies.lease.attachmentId);
      loadWork.loadsCompleted += 1;
      acknowledged = value === null ? null : canonicalProjectContentAcknowledgement(value);
    } catch (error) {
      work.acknowledgement.push(Object.freeze({ ...loadWork }));
      return result(
        terminal("held", work, { workspace: captured.ref, accepted: latest, diagnostics: [error] }),
      );
    }
    work.acknowledgement.push(Object.freeze({ ...loadWork }));
    if (
      acknowledged !== null &&
      acknowledged.workspace.bindingIncarnation > dependencies.lease.bindingIncarnation
    ) {
      return result(
        terminal("held", work, {
          workspace: captured.ref,
          accepted: latest,
          acknowledgement: acknowledged,
          diagnostics: [futureBindingIncarnationDiagnostic],
        }),
      );
    }
    // The folder still holds the newest content an earlier revision of this history put there (at
    // any later generation, since the watcher captures an installation's own write again): its
    // acknowledged content, or this binding's last installation when that installation's
    // acknowledgement did not land. That is no save, so installing over it loses nothing.
    const holdsEarlierContent = holdsEarlierAcceptedContent(
      captured.ref,
      newestKnownContent(acknowledged),
      prepared.plan.accepted.head,
    );
    if (!nativeWorkspaceMatchesAcceptedInstallationV2(captured, prepared.plan)) {
      if (
        !holdsEarlierContent &&
        acknowledged !== null &&
        acknowledged.attachmentId === captured.ref.attachmentId &&
        !sameHead(acknowledged.head, prepared.plan.accepted.head) &&
        acknowledgesInstallationTarget(acknowledged, prepared.plan)
      ) {
        const next = canonicalProjectContentAcknowledgement({
          ...acknowledged,
          head: prepared.plan.accepted.head,
        });
        const advanceWork = emptyAcknowledgementWork("settle-acknowledgement");
        let advanced: Awaited<ReturnType<typeof dependencies.acknowledgements.advance>>;
        try {
          advanceWork.advancesStarted += 1;
          workCount("native-binding.acknowledgement.advances");
          advanced = await dependencies.acknowledgements.advance(acknowledged, next);
          advanceWork.advancesCompleted += 1;
        } catch (error) {
          return result(
            terminal("held", work, {
              workspace: captured.ref,
              accepted: latest,
              acknowledgement: acknowledged,
              diagnostics: [error],
            }),
          );
        } finally {
          work.acknowledgement.push(Object.freeze({ ...advanceWork }));
        }
        if (advanced.kind !== "advanced") {
          return result(
            terminal("acknowledgement-required", work, {
              workspace: captured.ref,
              accepted: latest,
              acknowledgement: acknowledged,
              diagnostics: [advanced],
            }),
          );
        }
        workspaceAdvanced = true;
        retainedVerifiedSynchronization = null;
        refreshAfterInstallation = true;
        return result(
          terminal("acknowledgement-required", work, {
            workspace: captured.ref,
            accepted: latest,
            acknowledgement: next,
          }),
        );
      }
    }
    const changedPaths = [
      ...prepared.plan.sourceChanges.map((change) => change.path),
      ...prepared.plan.assetChanges.map((change) => change.path),
    ];
    const targetMaterial = acceptedNativeInstallationMaterialOfV1(input.material);
    const installationPath =
      targetMaterial.sources[0]?.path ?? targetMaterial.assets[0]?.path ?? ".";
    const expectedInstallationDiagnostics = () =>
      Object.freeze([acceptedInstallationHoldDiagnostic(installationPath)]);
    // An installation that started writing (the installer reports each write before it starts it)
    // and failed: the folder is captured again. Unchanged content means nothing landed, and the
    // binding knows the folder again; otherwise nothing counts as unsaved until an acknowledgement
    // lands. The status names the capture, the workspace the next installation expects.
    const recaptureAfterFailedWrite = async (): Promise<WorkspaceRevisionRefV2> => {
      if (installerWork.mutationsStarted === 0) return captured.ref;
      unrecapturedWrite = Object.freeze({ path: installationPath });
      try {
        const attempt = await dependencies.snapshotter.captureSavedRevision(signal);
        work.capture.push(attempt.work);
        if (attempt.outcome.kind !== "captured") return captured.ref;
        const after = attempt.outcome.revision;
        retainedCaptured = after;
        retainedCaptureHasContinuity = true;
        if (
          after.ref.attachmentId === captured.ref.attachmentId &&
          after.ref.bindingIncarnation === captured.ref.bindingIncarnation &&
          after.ref.contentId === captured.ref.contentId
        ) {
          unrecapturedWrite = null;
        }
        return after.ref;
      } catch {
        return captured.ref;
      }
    };
    const exactWitness =
      pendingInstallationWitness !== null &&
      pendingInstallationWitness.acceptedRevisionId === prepared.plan.accepted.acceptedRevisionId &&
      pendingInstallationWitness.acceptedRecordId === prepared.plan.accepted.acceptedRecordId &&
      pendingInstallationWitness.intentId === prepared.plan.deliveryIntent.intentId &&
      sameWorkspace(pendingInstallationWitness.captured.ref, captured.ref);
    const expectedWorkspace = prepared.plan.expectedWorkspaceRevision;
    if (
      retainedRecoveredWorkspace === null &&
      retainedInstallRecovery !== null &&
      sameWorkspace(retainedInstallRecovery.workspaceRevision.ref, captured.ref) &&
      sameHead(retainedInstallRecovery.candidateKey.head, prepared.plan.accepted.head)
    ) {
      try {
        const recovered = await dependencies.recovery.recoverNative(
          {
            request: retainedInstallRecovery,
            reason: "observation-gap",
          },
          signal,
        );
        work.recovery.push(recovered.work);
        if (recovered.outcome.kind !== "recovered") {
          return result(
            terminal(
              recovered.outcome.kind === "cancelled"
                ? "cancelled"
                : recovered.outcome.kind === "stale"
                  ? "stale"
                  : recovered.outcome.kind === "refused"
                    ? "refused"
                    : "held",
              work,
              {
                workspace: captured.ref,
                accepted: latest,
                diagnostics:
                  "diagnostics" in recovered.outcome
                    ? recovered.outcome.diagnostics
                    : [recovered.outcome],
                coldReason: "observation-gap",
              },
            ),
          );
        }
        retainedRecoveredWorkspace = captured.ref;
        retainedInstallRecovery = null;
      } catch (error) {
        return result(
          terminal("held", work, {
            workspace: captured.ref,
            accepted: latest,
            diagnostics: [error],
            coldReason: "observation-gap",
          }),
        );
      }
    }
    const observedNoWrite =
      retainedCaptureHasContinuity &&
      captured.ref.attachmentId === expectedWorkspace.attachmentId &&
      captured.ref.bindingIncarnation === expectedWorkspace.bindingIncarnation &&
      captured.ref.generation >= expectedWorkspace.generation &&
      captured.ref.contentId === expectedWorkspace.contentId;
    const recoveredRestartPrecondition =
      retainedRecoveredWorkspace !== null &&
      sameWorkspace(retainedRecoveredWorkspace, captured.ref) &&
      captured.ref.attachmentId === expectedWorkspace.attachmentId &&
      captured.ref.bindingIncarnation > expectedWorkspace.bindingIncarnation &&
      captured.ref.contentId === expectedWorkspace.contentId;
    const recoveredAcknowledgedContent =
      retainedRecoveredWorkspace !== null &&
      sameWorkspace(retainedRecoveredWorkspace, captured.ref) &&
      current.acknowledgement !== null &&
      sameHead(current.acknowledgement.head, prepared.plan.accepted.head) &&
      current.acknowledgement.workspace.attachmentId === captured.ref.attachmentId &&
      current.acknowledgement.workspace.contentId === captured.ref.contentId;
    // The intent bound the folder as its candidate was built, and an earlier revision's
    // installation can land between that and this one: the folder then holds that earlier
    // revision's content, so nothing unadmitted is in it, and the plan (made from this capture)
    // installs over it.
    // Follow-up, not handled: a restart between the earlier installation and this one starts a new
    // binding incarnation, so this check fails and the delivery holds KST_SOURCE_INSTALL_HELD permanently, as
    // before. Safe (nothing is written), the same symptom at a smaller window.
    const earlierContentSincePrecondition =
      holdsEarlierContent &&
      captured.ref.attachmentId === expectedWorkspace.attachmentId &&
      captured.ref.bindingIncarnation === expectedWorkspace.bindingIncarnation &&
      captured.ref.generation > expectedWorkspace.generation;
    const installationPlan =
      recoveredRestartPrecondition || earlierContentSincePrecondition
        ? Object.freeze({
            ...prepared.plan,
            expectedWorkspaceRevision: Object.freeze({ ...captured.ref }),
          })
        : prepared.plan;
    // This exact record and capture were already acknowledged and verified (the post-commit
    // settlement of a folder save does both): the source step only re-proves the folder, and the
    // acknowledgement is not advanced a second time.
    const priorSynchronization = retainedVerifiedSynchronization;
    const acknowledgedNow = current.acknowledgement;
    if (
      changedPaths.length === 0 &&
      priorSynchronization !== null &&
      priorSynchronization.acceptedRevisionId === prepared.plan.accepted.acceptedRevisionId &&
      priorSynchronization.acceptedRecordId === prepared.plan.accepted.acceptedRecordId &&
      sameWorkspace(priorSynchronization.workspace, captured.ref) &&
      acknowledgedNow !== null &&
      sameHead(acknowledgedNow.head, prepared.plan.accepted.head) &&
      sameWorkspace(acknowledgedNow.workspace, captured.ref)
    ) {
      const status = await verifyAcknowledgedSynchronization(
        captured,
        ownAcceptedSnapshot(latest),
        acknowledgedNow,
        work,
        signal,
        [],
        "during accepted installation replay",
        observeSettlement,
      );
      if (verifiedSynchronization) pendingInstallationWitness = null;
      return result(status);
    }
    if (
      changedPaths.length === 0 &&
      !exactWitness &&
      !observedNoWrite &&
      !recoveredRestartPrecondition &&
      !recoveredAcknowledgedContent
    ) {
      // Only a stuck no-write acknowledgement needs this complete target check.
      // It grants no write or confirmation authority: settlement freshly verifies
      // this exact capture and head, without requiring predecessor continuity.
      const freshNoWriteAcknowledgement =
        captured.ref.attachmentId === expectedWorkspace.attachmentId &&
        (captured.ref.bindingIncarnation > expectedWorkspace.bindingIncarnation ||
          (captured.ref.bindingIncarnation === expectedWorkspace.bindingIncarnation &&
            captured.ref.generation >= expectedWorkspace.generation)) &&
        nativeWorkspaceMatchesAcceptedInstallationV2(captured, prepared.plan);
      if (!freshNoWriteAcknowledgement) {
        return result(
          terminal("acknowledgement-required", work, {
            workspace: captured.ref,
            accepted: latest,
            diagnostics: expectedInstallationDiagnostics(),
          }),
        );
      }
    }
    if (changedPaths.length > 0) {
      // When this exact head is already acknowledged, its content reached the folder, so other
      // content is a save newer than the head and native authoring observes it. The plan's expected
      // revision can be that same capture, so this is checked apart from it: installing would delete
      // the save.
      const headAcknowledgedBeforeSave = workspaceAdvancedPastAcknowledgedHeadV2(
        acknowledged,
        prepared.plan.accepted.head,
        captured.ref,
      );
      if (
        headAcknowledgedBeforeSave ||
        (!sameWorkspace(captured.ref, prepared.plan.expectedWorkspaceRevision) &&
          !recoveredRestartPrecondition &&
          !earlierContentSincePrecondition)
      ) {
        workspaceAdvanced = headAcknowledgedBeforeSave;
        return result(
          terminal("acknowledgement-required", work, {
            workspace: captured.ref,
            accepted: latest,
            diagnostics: expectedInstallationDiagnostics(),
          }),
        );
      }
      try {
        installation = await input.installer.install(
          installationPlan,
          signal,
          (operation, byteLength = 0) => {
            if (operation === "scan-started") installerWork.scansStarted += 1;
            else if (operation === "scan-completed") installerWork.scansCompleted += 1;
            else if (operation === "directory-read") installerWork.directoriesRead += 1;
            else if (operation === "entry-enumerated") installerWork.entriesEnumerated += 1;
            else if (operation === "file-read") {
              installerWork.filesRead += 1;
              installerWork.bytesRead += byteLength;
            } else if (operation === "hash-started") installerWork.hashesStarted += 1;
            else if (operation === "hash-completed") installerWork.hashesCompleted += 1;
            else if (operation === "workspace-id-started") installerWork.workspaceIdsStarted += 1;
            else if (operation === "workspace-id-completed")
              installerWork.workspaceIdsCompleted += 1;
            else if (operation === "mutation-started") installerWork.mutationsStarted += 1;
            else if (operation === "mutation-completed") {
              installerWork.mutationsCompleted += 1;
              installerWork.bytesWritten += byteLength;
            } else if (operation === "delete-completed") installerWork.deletesCompleted += 1;
          },
        );
      } catch (error) {
        return result(
          terminal("held", work, {
            workspace: await recaptureAfterFailedWrite(),
            accepted: latest,
            diagnostics: [error],
          }),
        );
      }
      const receipts = installation.kind === "installed" ? installation.receipts : [];
      const receiptPaths = receipts.map((receipt) => receipt.canonicalPath);
      if (
        installation.kind !== "installed" ||
        receiptPaths.length !== changedPaths.length ||
        new Set(receiptPaths).size !== changedPaths.length ||
        changedPaths.some((path) => !receiptPaths.includes(path))
      ) {
        return result(
          terminal("acknowledgement-required", work, {
            workspace: await recaptureAfterFailedWrite(),
            accepted: latest,
            diagnostics: [installation],
          }),
        );
      }
      if (installerWork.mutationsStarted > 0) {
        unrecapturedWrite = Object.freeze({ path: installationPath });
      }
    }
    let recaptured = captured;
    if (changedPaths.length > 0) {
      let recapturedAttempt: Awaited<
        ReturnType<NativeWorkspaceSnapshotterV2["captureSavedRevision"]>
      >;
      try {
        recapturedAttempt = await dependencies.snapshotter.captureSavedRevision(signal);
        work.capture.push(recapturedAttempt.work);
      } catch (error) {
        return result(
          terminal("held", work, {
            workspace: captured.ref,
            accepted: latest,
            diagnostics: [error],
          }),
        );
      }
      if (recapturedAttempt.outcome.kind !== "captured") {
        return result(
          terminal(recapturedAttempt.outcome.kind === "cancelled" ? "cancelled" : "held", work, {
            workspace: captured.ref,
            accepted: latest,
            diagnostics:
              "diagnostics" in recapturedAttempt.outcome
                ? recapturedAttempt.outcome.diagnostics
                : [recapturedAttempt.outcome],
          }),
        );
      }
      recaptured = recapturedAttempt.outcome.revision;
      retainedCaptured = recaptured;
      retainedCaptureHasContinuity = true;
      if (
        recaptured.ref.attachmentId !== captured.ref.attachmentId ||
        recaptured.ref.bindingIncarnation !== captured.ref.bindingIncarnation ||
        recaptured.ref.generation <= captured.ref.generation ||
        !nativeWorkspaceMatchesAcceptedInstallationV2(recaptured, installationPlan)
      ) {
        return result(
          terminal("acknowledgement-required", work, {
            workspace: recaptured.ref,
            accepted: latest,
            diagnostics: [new TypeError("installed workspace does not match accepted content")],
          }),
        );
      }
      lastInstallation = Object.freeze({
        workspace: recaptured.ref,
        revision: recaptured,
        head: prepared.plan.accepted.head,
      });
      unrecapturedWrite = null;
      pendingInstallationWitness = Object.freeze({
        acceptedRevisionId: prepared.plan.accepted.acceptedRevisionId,
        acceptedRecordId: prepared.plan.accepted.acceptedRecordId,
        intentId: prepared.plan.deliveryIntent.intentId,
        captured: recaptured,
      });
    }
    const acknowledgementWork = emptyAcknowledgementWork("load-acknowledged-input");
    let prior: ProjectContentAcknowledgementV2 | null;
    try {
      acknowledgementWork.loadsStarted += 1;
      const value = await dependencies.acknowledgements.load(dependencies.lease.attachmentId);
      acknowledgementWork.loadsCompleted += 1;
      prior = value === null ? null : canonicalProjectContentAcknowledgement(value);
    } catch (error) {
      work.acknowledgement.push(Object.freeze({ ...acknowledgementWork }));
      return result(
        terminal("held", work, {
          workspace: recaptured.ref,
          accepted: latest,
          diagnostics: [error],
        }),
      );
    }
    work.acknowledgement.push(Object.freeze({ ...acknowledgementWork }));
    try {
      const settled = await settleAcknowledgement(
        recaptured,
        prepared.plan.accepted.head,
        prior,
        ownAcceptedSnapshot(latest),
        work,
        emptyAcknowledgementWork("settle-acknowledgement"),
        signal,
        [],
        observeSettlement,
      );
      if (verifiedSynchronization) pendingInstallationWitness = null;
      return result(settled);
    } catch (error) {
      return result(
        terminal("held", work, {
          workspace: recaptured.ref,
          accepted: latest,
          acknowledgement: prior,
          diagnostics: [error],
        }),
      );
    }
  };

  const enqueue = <Result>(operation: () => Promise<Result>): Promise<Result> => {
    const queued = operationTail.then(operation, operation);
    operationTail = queued.then(
      () => undefined,
      () => undefined,
    );
    return queued;
  };

  const schedule = (signal = new AbortController().signal, changedOnly = false) => {
    // A refresh that began paused only observes saves; a resumed binding queues its own
    // reconciliation instead of adopting that paused result.
    if (refreshRun !== null && (paused || !refreshRunObservedPaused)) {
      // A save that joins a running reconciliation may postdate its capture: one more follows.
      // Only when every join is changed-only is that one changed-only too.
      if (!paused && refreshRunBegan) {
        refreshAgain = changedOnly && refreshAgain !== "full" ? "changed-only" : "full";
      } else if (!changedOnly) refreshRunChangedOnly = false;
      return refreshRun;
    }
    refreshRunObservedPaused = false;
    refreshRunBegan = false;
    refreshRunChangedOnly = changedOnly;
    const queued = enqueue(() => {
      let changed = false;
      if (refreshRun === tracked) {
        refreshRunObservedPaused = paused;
        refreshRunBegan = true;
        changed = refreshRunChangedOnly;
      }
      return runRefresh(signal, changed);
    });
    const tracked = queued.finally(() => {
      const again = refreshRun === tracked && refreshAgain;
      if (refreshRun === tracked) {
        refreshRun = null;
        refreshAgain = false;
      }
      if (refreshAfterVendoring || again) {
        const onlyChanged = !refreshAfterVendoring && again === "changed-only";
        refreshAfterVendoring = false;
        void schedule(undefined, onlyChanged).catch(() => undefined);
      }
    });
    refreshRun = tracked;
    return tracked;
  };

  const runSynchronizationQuery = async (
    signal: AbortSignal,
  ): Promise<NativeWorkspaceSynchronizationQueryV2> => {
    const work = emptyAttemptWork();
    const result = (
      outcome: NativeWorkspaceSynchronizationQueryV2["outcome"],
      diagnostics: readonly unknown[],
    ): NativeWorkspaceSynchronizationQueryV2 =>
      Object.freeze({
        outcome,
        status: closed
          ? Object.freeze({ ...current, phase: "detached" as const, confirmation: null })
          : current,
        diagnostics: Object.freeze([...diagnostics]),
        work: freezeAttemptWork(work),
      });
    if (closed) {
      return result("held", [new TypeError("native workspace binding is detached")]);
    }
    const captured = retainedCaptured;
    if (captured === null) {
      return result("not-synchronized", [
        new TypeError("native synchronization query has no retained authentic capture"),
      ]);
    }

    const acknowledgementWork = emptyAcknowledgementWork("load-acknowledged-input");
    let acknowledgement: ProjectContentAcknowledgementV2 | null;
    let acknowledgementError: unknown = null;
    try {
      acknowledgementWork.loadsStarted += 1;
      const value = await dependencies.acknowledgements.load(dependencies.lease.attachmentId);
      acknowledgementWork.loadsCompleted += 1;
      acknowledgement = value === null ? null : canonicalProjectContentAcknowledgement(value);
    } catch (error) {
      acknowledgement = null;
      acknowledgementError = error;
    } finally {
      work.acknowledgement.push(Object.freeze({ ...acknowledgementWork }));
    }
    if (acknowledgementError !== null) {
      return result("held", [acknowledgementError]);
    }
    if (acknowledgement === null) {
      return result("not-synchronized", [
        new TypeError("native synchronization query found no durable acknowledgement"),
      ]);
    }

    const evidence = await readSynchronizationEvidence(
      captured,
      null,
      acknowledgement,
      work,
      signal,
      "during synchronization query",
    );
    return result(
      evidence.kind === "current" ? "synchronized" : evidence.kind,
      evidence.diagnostics,
    );
  };

  const detach = async (): Promise<NativeWorkspaceBindingStatusV2> => {
    if (detachRun !== null) return detachRun;
    closed = true;
    const priorOperations = operationTail;
    detachRun = (async () => {
      await priorOperations;
      const abandoned = pending;
      pending = null;
      if (abandoned !== null) {
        const work = emptyAttemptWork();
        const cleanupDiagnostics = await releaseExactCandidate(abandoned.candidate, work);
        terminal(cleanupDiagnostics.length > 0 ? "held" : "detached", work, {
          workspace: abandoned.captured.ref,
          accepted: abandoned.accepted,
          acknowledgement: abandoned.acknowledgement,
          diagnostics: cleanupDiagnostics,
        });
      }
      await Promise.allSettled([dependencies.snapshotter.close(), dependencies.lease.release()]);
      paused = false;
      const settled = closingStatus;
      current = Object.freeze(
        settled ?? {
          ...current,
          phase: "detached" as const,
          confirmation: null,
          work: freezeAttemptWork(emptyAttemptWork()),
        },
      );
      for (const listener of listeners) {
        try {
          listener(current);
        } catch {
          /* status observers have no binding authority */
        }
      }
      return current;
    })();
    operationTail = detachRun.then(
      () => undefined,
      () => undefined,
    );
    return detachRun;
  };

  return Object.freeze<NativeWorkspaceBindingV2>({
    start(signal?: AbortSignal) {
      if (started) return refreshRun ?? Promise.resolve(current);
      started = true;
      return schedule(signal);
    },
    refresh: schedule,
    pause() {
      paused = true;
      return publish({ ...current, phase: closed ? "detached" : "paused" });
    },
    resume(signal?: AbortSignal, reconcile = true) {
      paused = false;
      return reconcile ? schedule(signal) : Promise.resolve(current);
    },
    adoptAdmittedCapture(revision) {
      return enqueue(async () => {
        if (closed) return terminal("detached", emptyAttemptWork());
        if (!paused) throw new TypeError("only a paused binding adopts an admitted capture");
        if (
          revision.ref.attachmentId !== dependencies.lease.attachmentId ||
          revision.ref.bindingIncarnation !== dependencies.lease.bindingIncarnation
        ) {
          throw new TypeError("captured workspace does not belong to the active lease");
        }
        // The binding did not watch continuously from this capture, so it claims no continuity:
        // installation fences it by its content, never as an observed no-write.
        retainedCaptured = revision;
        retainedCaptureHasContinuity = false;
        retainedVerifiedSynchronization = null;
        pendingInstallationWitness = null;
        return terminal("paused", emptyAttemptWork(), { workspace: revision.ref });
      });
    },
    confirm(
      confirmation: NativeWorkspaceBindingConfirmationV2,
      signal = new AbortController().signal,
    ) {
      return enqueue(async () => {
        if (closed) return terminal("detached", emptyAttemptWork());
        if (paused) return terminal("paused", emptyAttemptWork());
        const selected = pending;
        if (
          selected === null ||
          confirmation.assessmentId !== selected.candidate.gate.assessment.assessmentId
        ) {
          return terminal("stale", emptyAttemptWork(), {
            diagnostics: [new TypeError("native confirmation is not current")],
          });
        }
        pending = null;
        const work = emptyAttemptWork();
        const acknowledgementWork = emptyAcknowledgementWork("settle-acknowledgement");
        let verification: Awaited<ReturnType<NativeWorkspaceSnapshotterV2["verifyCurrent"]>>;
        try {
          verification = await dependencies.snapshotter.verifyCurrent(selected.captured, signal);
          work.capture.push(verification.work);
        } catch (error) {
          const cleanupDiagnostics = await releaseExactCandidate(selected.candidate, work);
          return terminal("held", work, {
            workspace: selected.captured.ref,
            accepted: selected.accepted,
            acknowledgement: selected.acknowledgement,
            diagnostics: [error, ...cleanupDiagnostics],
          });
        }
        if (verification.outcome.kind !== "current") {
          const diagnostics =
            verification.outcome.kind === "changed"
              ? [new TypeError("native workspace changed before confirmation")]
              : "diagnostics" in verification.outcome
                ? verification.outcome.diagnostics
                : [verification.outcome];
          const cleanupDiagnostics = await releaseExactCandidate(selected.candidate, work);
          return terminal(
            cleanupDiagnostics.length > 0
              ? "held"
              : verification.outcome.kind === "cancelled"
                ? "cancelled"
                : verification.outcome.kind === "changed"
                  ? "stale"
                  : "held",
            work,
            {
              workspace: selected.captured.ref,
              accepted: selected.accepted,
              acknowledgement: selected.acknowledgement,
              diagnostics: [...diagnostics, ...cleanupDiagnostics],
            },
          );
        }
        try {
          const committed = await dependencies.authoring.commit(
            selected.candidate,
            confirmation,
            signal,
            "folder",
          );
          return await afterCommit(
            committed,
            selected.candidate,
            selected.captured,
            selected.accepted,
            selected.acknowledgement,
            work,
            acknowledgementWork,
            signal,
          );
        } catch (error) {
          return terminal("held", work, {
            workspace: selected.captured.ref,
            accepted: selected.accepted,
            acknowledgement: selected.acknowledgement,
            diagnostics: [error],
          });
        }
      });
    },
    installAccepted(input, signal = new AbortController().signal) {
      let owned: Parameters<typeof runInstallAccepted>[0];
      const detached = emptyInstallationWork();
      try {
        const material = acceptedNativeInstallationMaterialOfV1(input.material);
        owned = Object.freeze({
          accepted: material.accepted,
          deliveryIntent: material.deliveryIntent,
          material: input.material,
          installer: input.installer,
        });
      } catch (error) {
        return enqueue(async () =>
          Object.freeze({
            status: terminal("acknowledgement-required", emptyAttemptWork(), {
              diagnostics: [error],
            }),
            verifiedSynchronization: false,
            workspaceAdvanced: false,
            installation: null,
            targetWork: Object.freeze({ ...detached }),
            installerWork: Object.freeze(emptyContentInstallationWork()),
          }),
        );
      }
      return enqueue(() =>
        runInstallAccepted(owned, signal, Object.freeze({ ...detached })),
      ).finally(() => {
        if (!refreshAfterInstallation) return;
        refreshAfterInstallation = false;
        void schedule().catch(() => undefined);
      });
    },
    querySynchronization(signal = new AbortController().signal) {
      return enqueue(() => runSynchronizationQuery(signal));
    },
    status: () => current,
    subscribe(listener: (status: NativeWorkspaceBindingStatusV2) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    detach,
  });
}
