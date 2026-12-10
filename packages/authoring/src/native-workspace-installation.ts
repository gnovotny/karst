import {
  acceptedNativeInstallationMaterialOfV1,
  type AcceptedNativeInstallationMaterialV1,
} from "./accepted-project-history/native-installation-material.js";
import type {
  ProjectAssetContentIdV1,
  ProjectAssetMimeV2,
  SavedWorkspaceRevisionV2,
  WorkspaceRevisionRefV2,
} from "./project-preparation-foundation.js";
import type {
  AcceptedProjectRevisionV3,
  ProjectDeliveryIntentV4,
} from "./project-revision-values.js";

export interface NativeWorkspaceAcceptedInstallationWorkV2 {
  readonly acceptedCodecCallsStarted: number;
  readonly acceptedCodecCallsCompleted: number;
  readonly intentCodecCallsStarted: number;
  readonly intentCodecCallsCompleted: number;
  readonly sourceOwnershipStarted: number;
  readonly sourceOwnershipCompleted: number;
  readonly sourceUnitsOwned: number;
  readonly sourceBytesOwned: number;
  readonly sourceHashesStarted: number;
  readonly sourceHashesCompleted: number;
  readonly sourceTreesStarted: number;
  readonly sourceTreesCompleted: number;
  readonly sourceTreeBlobHashes: number;
  readonly sourceTreeOperations: number;
  readonly assetOwnershipStarted: number;
  readonly assetOwnershipCompleted: number;
  readonly assetUnitsOwned: number;
  readonly assetBytesOwned: number;
  readonly assetHashesStarted: number;
  readonly assetHashesCompleted: number;
  readonly assetTreesStarted: number;
  readonly assetTreesCompleted: number;
  readonly assetTreeNodesWritten: number;
}

export type NativeWorkspaceAcceptedInstallationObserverV2 = (
  operation:
    | "accepted-codec-started"
    | "accepted-codec-completed"
    | "intent-codec-started"
    | "intent-codec-completed"
    | "source-ownership-started"
    | "source-ownership-completed"
    | "source-unit-owned"
    | "source-hash-started"
    | "source-hash-completed"
    | "source-tree-started"
    | "source-tree-completed"
    | "source-tree-blob-hash"
    | "source-tree-operation"
    | "asset-ownership-started"
    | "asset-ownership-completed"
    | "asset-unit-owned"
    | "asset-hash-started"
    | "asset-hash-completed"
    | "asset-tree-started"
    | "asset-tree-completed"
    | "asset-tree-node-written",
  byteLength?: number,
) => void;

interface NativeWorkspaceSourceInstallationChangeV2 {
  readonly kind: "source";
  readonly path: string;
  readonly expectedContentHash: `b3:${string}` | null;
  readonly targetContentHash: `b3:${string}` | null;
  readonly targetBytes: Uint8Array | null;
}

interface NativeWorkspaceAssetInstallationStateV2 {
  readonly contentId: ProjectAssetContentIdV1;
  readonly byteLength: number;
  readonly mimeType: ProjectAssetMimeV2;
}

interface NativeWorkspaceAssetInstallationChangeV2 {
  readonly kind: "asset";
  readonly path: string;
  readonly expected: NativeWorkspaceAssetInstallationStateV2 | null;
  readonly target:
    | (NativeWorkspaceAssetInstallationStateV2 & {
        readonly bytes: Uint8Array;
      })
    | null;
}

export interface NativeWorkspaceContentInstallationPlanV2 {
  readonly expectedWorkspaceRevision: WorkspaceRevisionRefV2;
  readonly sourceChanges: readonly NativeWorkspaceSourceInstallationChangeV2[];
  readonly assetChanges: readonly NativeWorkspaceAssetInstallationChangeV2[];
}

export interface NativeWorkspaceAcceptedInstallationPlanV2 extends NativeWorkspaceContentInstallationPlanV2 {
  readonly revision: 2;
  readonly accepted: AcceptedProjectRevisionV3;
  readonly deliveryIntent: ProjectDeliveryIntentV4;
  readonly expectedWorkspaceRevision: WorkspaceRevisionRefV2;
  readonly targetSources: readonly Readonly<{
    path: string;
    contentHash: `b3:${string}`;
  }>[];
  readonly targetAssets: readonly Readonly<{
    path: string;
    contentId: ProjectAssetContentIdV1;
    byteLength: number;
    mimeType: ProjectAssetMimeV2;
  }>[];
  readonly sourceChanges: readonly NativeWorkspaceSourceInstallationChangeV2[];
  readonly assetChanges: readonly NativeWorkspaceAssetInstallationChangeV2[];
}

/** Build an exact inverse installation from a newly captured basis to retained captured bytes. */
export function nativeWorkspaceCapturedRestorationPlanV2(
  expected: SavedWorkspaceRevisionV2,
  target: SavedWorkspaceRevisionV2,
): NativeWorkspaceContentInstallationPlanV2 {
  const expectedSources = new Map(expected.sources.map((row) => [row.canonicalPath, row] as const));
  const targetSources = new Map(target.sources.map((row) => [row.canonicalPath, row] as const));
  const sourceChanges = [...new Set([...expectedSources.keys(), ...targetSources.keys()])]
    .sort()
    .flatMap((path) => {
      const before = expectedSources.get(path);
      const after = targetSources.get(path);
      if (before?.contentHash === after?.contentHash) return [];
      return [
        Object.freeze({
          kind: "source" as const,
          path,
          expectedContentHash: before?.contentHash ?? null,
          targetContentHash: after?.contentHash ?? null,
          targetBytes: after === undefined ? null : Uint8Array.from(after.bytes),
        }),
      ];
    });
  const expectedAssets = new Map(expected.assets.map((row) => [row.path, row] as const));
  const targetAssets = new Map(target.assets.map((row) => [row.path, row] as const));
  const assetChanges = [...new Set([...expectedAssets.keys(), ...targetAssets.keys()])]
    .sort()
    .flatMap((path) => {
      const before = expectedAssets.get(path);
      const after = targetAssets.get(path);
      if (before?.contentId === after?.contentId) return [];
      return [
        Object.freeze({
          kind: "asset" as const,
          path,
          expected: before === undefined ? null : assetState(before),
          target:
            after === undefined
              ? null
              : Object.freeze({
                  ...assetState(after),
                  bytes: Uint8Array.from(after.bytes),
                }),
        }),
      ];
    });
  return Object.freeze({
    expectedWorkspaceRevision: Object.freeze({ ...expected.ref }),
    sourceChanges: Object.freeze(sourceChanges),
    assetChanges: Object.freeze(assetChanges),
  });
}

const sameHead = (
  left: AcceptedProjectRevisionV3["head"],
  right: AcceptedProjectRevisionV3["head"],
): boolean =>
  left.sessionId === right.sessionId &&
  left.walEpoch === right.walEpoch &&
  left.seq === right.seq &&
  left.projectId === right.projectId;

const assetState = (
  value: NativeWorkspaceAssetInstallationStateV2,
): NativeWorkspaceAssetInstallationStateV2 =>
  Object.freeze({
    contentId: value.contentId,
    byteLength: value.byteLength,
    mimeType: value.mimeType,
  });

/**
 * Validate one retained accepted delivery against its exact captured
 * precondition and construct the private source-and-asset installation delta.
 */
export async function nativeWorkspaceAcceptedInstallationPlanV2(
  input: {
    readonly captured: SavedWorkspaceRevisionV2;
    readonly material: AcceptedNativeInstallationMaterialV1;
    readonly restoration?: true;
  },
  observe?: NativeWorkspaceAcceptedInstallationObserverV2,
): Promise<{
  readonly plan: NativeWorkspaceAcceptedInstallationPlanV2;
  readonly work: NativeWorkspaceAcceptedInstallationWorkV2;
}> {
  const material = acceptedNativeInstallationMaterialOfV1(input.material);
  const { accepted, deliveryIntent } = material;
  if (
    accepted.deliveryIntentId !== deliveryIntent.intentId ||
    !sameHead(accepted.head, deliveryIntent.head)
  ) {
    throw new TypeError("accepted installation intent does not match its accepted record");
  }
  const expectedWorkspaceRevision =
    input.restoration === true
      ? input.captured.ref
      : deliveryIntent.content.kind === "install-required"
        ? deliveryIntent.content.expectedWorkspaceRevision
        : null;
  if (expectedWorkspaceRevision === null)
    throw new TypeError("accepted installation lacks its exact captured workspace precondition");

  const capturedSources = new Map(input.captured.sources.map((row) => [row.canonicalPath, row]));
  const targetSources = new Map(material.sources.map((row) => [row.path, row]));
  let sourceBytesOwned = 0;
  let sourceUnitsOwned = 0;
  const sourceChanges = [...new Set([...capturedSources.keys(), ...targetSources.keys()])]
    .sort()
    .flatMap((path) => {
      const before = capturedSources.get(path);
      const after = targetSources.get(path);
      if (before?.contentHash === after?.contentHash) return [];
      const targetBytes = after === undefined ? null : material.sourceBytes(path);
      if (targetBytes !== null) {
        sourceUnitsOwned += 1;
        sourceBytesOwned += targetBytes.length;
        observe?.("source-unit-owned", targetBytes.length);
      }
      return [
        Object.freeze({
          kind: "source" as const,
          path,
          expectedContentHash: before?.contentHash ?? null,
          targetContentHash: after?.contentHash ?? null,
          targetBytes,
        }),
      ];
    });
  const capturedAssets = new Map(input.captured.assets.map((row) => [row.path, row]));
  const targetAssets = new Map(material.assets.map((row) => [row.path, row]));
  let assetBytesOwned = 0;
  let assetUnitsOwned = 0;
  const assetChanges = [...new Set([...capturedAssets.keys(), ...targetAssets.keys()])]
    .sort()
    .flatMap((path) => {
      const before = capturedAssets.get(path);
      const after = targetAssets.get(path);
      if (
        before?.contentId === after?.contentId &&
        before?.byteLength === after?.byteLength &&
        before?.mimeType === after?.mimeType
      )
        return [];
      const target =
        after === undefined
          ? null
          : Object.freeze({
              contentId: after.contentId,
              byteLength: after.byteLength,
              mimeType: after.mimeType,
              bytes: material.assetBytes(path),
            });
      if (target !== null) {
        assetUnitsOwned += 1;
        assetBytesOwned += target.bytes.length;
        observe?.("asset-unit-owned", target.bytes.length);
      }
      return [
        Object.freeze({
          kind: "asset" as const,
          path,
          expected: before === undefined ? null : assetState(before),
          target,
        }),
      ];
    });
  const work: NativeWorkspaceAcceptedInstallationWorkV2 = Object.freeze({
    acceptedCodecCallsStarted: 0,
    acceptedCodecCallsCompleted: 0,
    intentCodecCallsStarted: 0,
    intentCodecCallsCompleted: 0,
    sourceOwnershipStarted: 0,
    sourceOwnershipCompleted: 0,
    sourceUnitsOwned,
    sourceBytesOwned,
    sourceHashesStarted: 0,
    sourceHashesCompleted: 0,
    sourceTreesStarted: 0,
    sourceTreesCompleted: 0,
    sourceTreeBlobHashes: 0,
    sourceTreeOperations: 0,
    assetOwnershipStarted: 0,
    assetOwnershipCompleted: 0,
    assetUnitsOwned,
    assetBytesOwned,
    assetHashesStarted: 0,
    assetHashesCompleted: 0,
    assetTreesStarted: 0,
    assetTreesCompleted: 0,
    assetTreeNodesWritten: 0,
  });
  return Object.freeze({
    plan: Object.freeze({
      revision: 2 as const,
      accepted,
      deliveryIntent,
      expectedWorkspaceRevision: Object.freeze({ ...expectedWorkspaceRevision }),
      targetSources: material.sources,
      targetAssets: material.assets,
      sourceChanges: Object.freeze(sourceChanges),
      assetChanges: Object.freeze(assetChanges),
    }),
    work,
  });
}

export function nativeWorkspaceMatchesAcceptedInstallationV2(
  captured: SavedWorkspaceRevisionV2,
  plan: NativeWorkspaceAcceptedInstallationPlanV2,
): boolean {
  const sourceByPath = new Map(
    captured.sources.map((source) => [source.canonicalPath, source.contentHash]),
  );
  const targetSourceByPath = new Map(
    plan.targetSources.map((source) => [source.path, source.contentHash]),
  );
  if (
    sourceByPath.size !== targetSourceByPath.size ||
    [...targetSourceByPath].some(([path, contentHash]) => sourceByPath.get(path) !== contentHash)
  )
    return false;

  const assetByPath = new Map(captured.assets.map((asset) => [asset.path, asset]));
  const targetAssetByPath = new Map(
    plan.targetAssets.map((asset) => [asset.path, asset.contentId]),
  );
  return (
    assetByPath.size === targetAssetByPath.size &&
    plan.targetAssets.every((target) => {
      const actual = assetByPath.get(target.path);
      return (
        actual?.contentId === target.contentId &&
        actual.byteLength === target.byteLength &&
        actual.mimeType === target.mimeType
      );
    })
  );
}
