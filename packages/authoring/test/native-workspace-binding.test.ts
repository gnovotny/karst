import { hashCanonicalId } from "@karst/crypto";
import { sourceContentHash } from "@karst/nf-transform/project-correspondence";
import {
  acceptedProjectRevisionIdV2,
  admitCompleteCanonicalProjectSource,
  buildCanonicalProjectSource,
  certifiedSourceTargetV1,
  enumerateProjectSource,
} from "@karst/atlas";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";

const projectAuthoringLifecycle = vi.hoisted(() => ({ abandon: vi.fn() }));

vi.mock("../src/project-authoring.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/project-authoring.js")>()),
  abandonProjectAuthoringAttemptV1: projectAuthoringLifecycle.abandon,
}));

import { createNativeChokidarWorkspaceBindingV2 } from "../src/native-chokidar-workspace-binding.js";
import { issueAcceptedNativeInstallationMaterialV1 } from "../src/accepted-project-history/native-installation-material.js";
import { nativeWorkspaceAcceptedInstallationPlanV2 } from "../src/native-workspace-installation.js";
import { createNativeWorkspaceBindingV2 } from "../src/native-workspace-binding.js";
import type {
  NativeAcceptedSnapshotV2,
  NativeAuthoringRequestV2,
  NativeWorkspaceBindingStatusV2,
  NativeWorkspaceContentInstallerV2,
  NativeWorkspaceCaptureAttemptV2,
  NativeWorkspaceCaptureWorkV2,
  NativeWorkspaceSnapshotterV2,
} from "../src/native-workspace-binding-contracts.js";
import type {
  ProjectAuthoring,
  ProjectAuthoringAssessmentAttemptV2,
  ProjectAuthoringAttemptWorkV2,
  ProjectAuthoringCandidateV2,
  ProjectAuthoringCommitAttemptV2,
  ProjectAuthoringCoordinator,
  ProjectAuthoringRecoveryAttemptV2,
} from "../src/project-authoring.js";
import { admissionReasonsDiagnosticV1 } from "../src/project-admission-policy.js";
import {
  acceptedAdmissionProofV3,
  acceptedProjectRevisionV3,
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  projectAssetManifestV1,
  projectDeliveryIntentV4,
} from "../src/project-revision-codecs.js";
import {
  canonicalCompleteProjectAssetsV1,
  canonicalProjectContentAcknowledgement,
  canonicalSavedWorkspaceRevisionV2,
  savedProjectAssetV1,
  savedWorkspaceContentIdV2,
  type ProjectContentAcknowledgementStore,
  type ProjectContentAcknowledgementV2,
  type SavedWorkspaceRevisionV2,
} from "../src/project-preparation-foundation.js";
import { emptyStableCaptureWork } from "../src/project-revision-preparer.js";
import type {
  AcceptedProjectRevisionV3,
  ResolvedDerivationContextV1,
} from "../src/project-revision-values.js";
import { createPortableSavedWorkspaceSnapshotterV2 } from "../src/portable-workspace-snapshotter.js";
import {
  FsProjectContentAcknowledgementStore,
  MemoryProjectContentAcknowledgementStore,
} from "../src/source-acknowledgement-store.js";
import { MemorySourceBlobStore } from "../src/source-blob-store.js";
import type { WorkspaceLease } from "../src/workspace-environment-contracts.js";

const E = new TextEncoder();
const id = <Prefix extends string>(prefix: Prefix, seed: string) =>
  hashCanonicalId(prefix, E.encode(seed)) as `${Prefix}${string}`;

/** A `sourceHash` over precomputed hashes by content id. */
const hashByContentId =
  (hashes: ReadonlyMap<string, `b3:${string}`>) =>
  (leaf: { readonly contentId: string }): `b3:${string}` =>
    hashes.get(leaf.contentId)!;

function sourceTarget(
  head: AcceptedProjectRevisionV3["head"],
  acceptedRevisionId: AcceptedProjectRevisionV3["acceptedRevisionId"],
) {
  return certifiedSourceTargetV1({
    revision: 1,
    head,
    acceptedRevisionId,
    acceptedTransitionId: id("apt3_b3:", `source-target:${head.sessionId}:${head.seq}`),
    rosterId: id("b3:", `source-target-roster:${head.sessionId}:${head.seq}`),
    ...(head.seq === 0
      ? {}
      : {
          correspondenceId: id(
            "pci1_b3:",
            `source-target-correspondence:${head.sessionId}:${head.seq}`,
          ),
        }),
  });
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

const EMPTY_AUTHORING_WORK = Object.freeze({
  nativeInput: Object.freeze([]),
  preparation: Object.freeze([]),
  history: Object.freeze([]),
  gate: Object.freeze([]),
  settlement: Object.freeze([]),
  stylePublication: Object.freeze([]),
  deliveryPublication: Object.freeze([]),
}) satisfies ProjectAuthoringAttemptWorkV2;

beforeEach(() => {
  projectAuthoringLifecycle.abandon.mockReset();
  projectAuthoringLifecycle.abandon.mockResolvedValue(
    Object.freeze({
      kind: "absent" as const,
      work: EMPTY_AUTHORING_WORK,
    }),
  );
});

const EMPTY_RECOVERY_WORK = Object.freeze({
  history: Object.freeze([]),
  nativeInput: Object.freeze([]),
  preparation: Object.freeze([]),
});

const CAPTURE_WORK = Object.freeze({
  filesystem: Object.freeze({
    attemptsStarted: 1,
    directoriesRead: 1,
    entriesEnumerated: 1,
    sourceFilesEnumerated: 2,
    sourceBytesEnumerated: 2,
    sourceFilesRead: 2,
    sourceBytesRead: 2,
    sourceFilesHashed: 2,
    sourceBytesHashed: 2,
    assetFilesEnumerated: 0,
    assetBytesEnumerated: 0,
    assetFilesRead: 0,
    assetBytesRead: 0,
    assetFilesHashed: 0,
    assetBytesHashed: 0,
  }),
  canonicalization: Object.freeze(emptyStableCaptureWork()),
}) satisfies NativeWorkspaceCaptureWorkV2;

function accepted(seq: number, contextId: `dc1_b3:${string}`): AcceptedProjectRevisionV3 {
  return Object.freeze({
    revision: 3,
    acceptedRevisionId: id("apr2_b3:", `accepted:${seq}`),
    acceptedRecordId: id("aprr3_b3:", `record:${seq}`),
    head: Object.freeze({
      sessionId: "native-session",
      walEpoch: "native-epoch",
      seq,
      projectId: id("npr2_b3:", `project:${seq}`),
    }),
    derivationAuthority: Object.freeze({
      kind: "derivation-context" as const,
      derivationContextId: contextId,
    }),
  }) as unknown as AcceptedProjectRevisionV3;
}

function annotationAtAcceptance(value: AcceptedProjectRevisionV3) {
  return Object.freeze({
    revision: 1 as const,
    accepted: Object.freeze({
      acceptedRevisionId: value.acceptedRevisionId,
      acceptedRecordId: value.acceptedRecordId,
    }),
    title: "Update project revision",
    description: null,
    milestoneId: null,
    titleSource: "generated" as const,
    titleFormatVersion: 1 as const,
    version: 0,
    sequence: value.head.seq,
    acceptedAt: 0,
    origin: "folder" as const,
    restoreProvenance: null,
  });
}

function snapshot(
  value: AcceptedProjectRevisionV3,
  context: ResolvedDerivationContextV1,
): NativeAcceptedSnapshotV2 {
  return Object.freeze({
    accepted: value,
    derivationContext: context,
  });
}

async function revision(
  generation: number,
  sourceText: string,
  bindingIncarnation = 1,
  assetBytes?: Uint8Array,
): Promise<SavedWorkspaceRevisionV2> {
  const bytes = E.encode(sourceText);
  const contentHash = await sourceContentHash(bytes);
  const asset =
    assetBytes === undefined ? null : savedProjectAssetV1("public/logo.png", assetBytes);
  const ref = {
    attachmentId: "native-attachment",
    bindingIncarnation,
    generation,
    contentId: savedWorkspaceContentIdV2(
      [{ canonicalPath: "src/value.ts", contentHash }],
      asset === null
        ? []
        : [
            {
              path: asset.path,
              contentId: asset.contentId,
              byteLength: asset.byteLength,
              mimeType: asset.mimeType,
            },
          ],
    ),
  };
  return canonicalSavedWorkspaceRevisionV2({
    revision: 2,
    ref,
    watchCursors: [{ adapter: "portable-full-rescan-v1", cursor: `cursor:${generation}` }],
    sources: [
      {
        canonicalPath: "src/value.ts",
        contentHash,
        bytes,
        scriptSnapshot: {
          getText: (start: number, end: number) => sourceText.slice(start, end),
          getLength: () => sourceText.length,
          getChangeRange: () => undefined,
        },
      },
    ],
    assets: asset === null ? [] : [asset],
  });
}

function lease(bindingIncarnation = 1): WorkspaceLease {
  return {
    attachmentId: "native-attachment",
    bindingIncarnation,
    roots: Object.freeze([{ realPath: "/native", projectPathPrefix: "" }]),
    token: "native-token",
    nextGeneration: () => 1,
    release: vi.fn(async () => {}),
  };
}

const currentVerification = async () => ({
  outcome: Object.freeze({ kind: "current" as const }),
  work: CAPTURE_WORK,
});

function capturedSnapshotter(value: SavedWorkspaceRevisionV2): NativeWorkspaceSnapshotterV2 {
  return {
    captureSavedRevision: vi.fn(async () => ({
      outcome: Object.freeze({ kind: "captured" as const, revision: value }),
      work: CAPTURE_WORK,
    })),
    verifyCurrent: vi.fn(currentVerification),
    close: vi.fn(async () => {}),
  };
}

async function acknowledged(
  store: ProjectContentAcknowledgementStore,
  blobs: MemorySourceBlobStore,
  captured: SavedWorkspaceRevisionV2,
  head: AcceptedProjectRevisionV3["head"],
  expected: ProjectContentAcknowledgementV2 | null = null,
) {
  const source = captured.sources[0]!;
  const stored = await blobs.put(source.bytes);
  const assets = await Promise.all(
    captured.assets.map(async (asset) => {
      const assetStored = await blobs.put(asset.bytes);
      return Object.freeze({
        path: asset.path,
        contentId: asset.contentId,
        byteLength: asset.byteLength,
        mimeType: asset.mimeType,
        blobRef: assetStored.blobRef,
      });
    }),
  );
  const acknowledgement = canonicalProjectContentAcknowledgement({
    revision: 2,
    attachmentId: captured.ref.attachmentId,
    workspace: captured.ref,
    head,
    sources: [
      {
        canonicalPath: source.canonicalPath,
        contentHash: source.contentHash,
        blobRef: stored.blobRef,
        origin: "end-user",
        generationTier: "end-user",
      },
    ],
    assets,
    observationProof: captured.watchCursors[0],
  });
  expect(await store.advance(expected, acknowledgement)).toEqual({ kind: "advanced" });
  return acknowledgement;
}

function authoringHarness(
  current: { value: NativeAcceptedSnapshotV2 },
  next: NativeAcceptedSnapshotV2,
  assessmentDiagnostics: readonly unknown[] = [],
) {
  const candidateFor = (
    request: NativeAuthoringRequestV2,
    disposition: "exact-captured" | "install-required" = "exact-captured",
  ) =>
    Object.freeze({
      nativeContent: Object.freeze({
        workspace: request.workspaceRevision.ref,
        disposition,
      }),
      gate: Object.freeze({
        kind: "allow" as const,
        assessment: Object.freeze({
          assessmentId: id("aa2_b3:", "native-assessment"),
          diagnostics: Object.freeze([...assessmentDiagnostics]),
        }),
      }),
    }) as unknown as ProjectAuthoringCandidateV2;
  const assess = vi.fn(
    async (
      _request: NativeAuthoringRequestV2,
      _signal: AbortSignal,
    ): Promise<ProjectAuthoringAssessmentAttemptV2> => ({
      kind: "ready" as const,
      candidate: candidateFor(_request),
      work: EMPTY_AUTHORING_WORK,
    }),
  );
  const commit = vi.fn(async (): Promise<ProjectAuthoringCommitAttemptV2> => {
    current.value = next;
    return {
      kind: "accepted" as const,
      accepted: next.accepted,
      annotationAtAcceptance: annotationAtAcceptance(next.accepted),
      work: EMPTY_AUTHORING_WORK,
    };
  });
  const recoverNative = vi.fn(async (): Promise<ProjectAuthoringRecoveryAttemptV2> => ({
    outcome: Object.freeze({ kind: "cancelled" as const }),
    work: Object.freeze({
      history: Object.freeze([]),
      nativeInput: Object.freeze([]),
      preparation: Object.freeze([]),
    }),
  }));
  return {
    authoring: { assess, commit } as unknown as ProjectAuthoring,
    recovery: { recoverNative } as Pick<ProjectAuthoringCoordinator, "recoverNative">,
    assess,
    commit,
    recoverNative,
    candidateFor,
  };
}

async function acceptedInstallationFixture(
  expected: SavedWorkspaceRevisionV2,
  targetText: string,
  context: ResolvedDerivationContextV1,
  extraSources: Readonly<Record<string, string>> = {},
  /** The head's sequence in the fixture's one session; each sequence is its own revision. */
  seq = 1,
) {
  const source = admitCompleteCanonicalProjectSource({
    revision: 1,
    files: [
      {
        path: "src/value.ts",
        kind: "module",
        bytes: E.encode(targetText),
      },
      ...Object.entries(extraSources).map(([path, text]) => ({
        path,
        kind: "module" as const,
        bytes: E.encode(text),
      })),
    ],
  });
  const sourceTree = await buildCanonicalProjectSource(source);
  const assets = canonicalCompleteProjectAssetsV1({ revision: 1, assets: [] });
  const assetManifest = projectAssetManifestV1({
    revision: 1,
    assetCount: 0,
    totalByteLength: 0,
    root: null,
  });
  const head = Object.freeze({
    sessionId: "native-restart-installation",
    walEpoch: "native-restart-installation-epoch",
    seq,
    projectId: id(
      "npr2_b3:",
      seq === 1 ? "native-restart-installation-project" : `native-installation-project:${seq}`,
    ),
  });
  const acceptedRevisionId = acceptedProjectRevisionIdV2({
    head,
    sourceManifestId: sourceTree.manifest.manifestId,
    projectAssetManifestId: assetManifest.manifestId,
    normalizedProjectRevisionId: head.projectId,
  });
  const intent = projectDeliveryIntentV4({
    revision: 4,
    head,
    sourceManifestId: sourceTree.manifest.manifestId,
    projectAssetManifestId: assetManifest.manifestId,
    content: { kind: "install-required", expectedWorkspaceRevision: expected.ref },
    normalizedProjectRevisionId: head.projectId,
    sourceTarget: sourceTarget(head, acceptedRevisionId),
    clientArtifactId: "client",
    serverArtifactId: "server",
    browserShellRuntimeId: "browser-shell",
    servingContractId: "serving-contract",
  });
  const acceptedRecord = acceptedProjectRevisionV3({
    revision: 3,
    admissionConfiguration: context.admissionConfiguration,
    acceptedRevisionId,
    head,
    sourceManifestId: sourceTree.manifest.manifestId,
    projectAssetManifestId: assetManifest.manifestId,
    derivedManifestId: id("dm2_b3:", "native-restart-installation-derived"),
    normalizedProjectRevisionId: head.projectId,
    derivationAuthority: {
      kind: "derivation-context",
      derivationContextId: context.id,
    },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: id("prep3_b3:", "native-restart-installation-prepared"),
      assessment: {
        kind: "admission-assessment",
        admissionAssessmentId: id("aa2_b3:", "native-restart-installation-assessment"),
      },
    }),
    authoredSites: {
      rosterId: id("b3:", "native-restart-installation-roster"),
      correspondenceId: id("pci1_b3:", "native-restart-installation-correspondence-record"),
      lineageWitnessIds: [],
    },
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
    deliveryIntentId: intent.intentId,
  });
  const installationMaterial = issueAcceptedNativeInstallationMaterialV1({
    accepted: acceptedRecord,
    deliveryIntent: intent,
    sourceTree,
    sourceHash: hashByContentId(
      new Map(
        await Promise.all(
          enumerateProjectSource(sourceTree).map(
            async (row) =>
              [
                row.contentId,
                await sourceContentHash(source.files.find((file) => file.path === row.path)!.bytes),
              ] as const,
          ),
        ),
      ),
    ),
    assetManifestId: assetManifest.manifestId,
    assets: [],
  });
  return { source, assets, intent, acceptedRecord, installationMaterial };
}

describe("final native workspace binding", () => {
  test("copies only changed accepted source bytes without rebuilding admitted manifests", async () => {
    const baseline = await revision(1, "export const value = 1;\n");
    const untouchedText = "export const untouched = 7;\n";
    const untouched = await revision(1, untouchedText);
    const sources = [
      ...baseline.sources,
      { ...untouched.sources[0]!, canonicalPath: "src/untouched.ts" },
    ];
    const captured = await canonicalSavedWorkspaceRevisionV2({
      ...baseline,
      ref: {
        ...baseline.ref,
        contentId: savedWorkspaceContentIdV2(
          sources.map(({ canonicalPath, contentHash }) => ({ canonicalPath, contentHash })),
          [],
        ),
      },
      sources,
    });
    const context = Object.freeze({
      id: id("dc1_b3:", "changed-only-installation"),
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    }) as unknown as ResolvedDerivationContextV1;
    const fixture = await acceptedInstallationFixture(
      captured,
      "export const value = 2;\n",
      context,
      { "src/untouched.ts": untouchedText },
    );
    const first = await nativeWorkspaceAcceptedInstallationPlanV2({
      captured,
      material: fixture.installationMaterial,
    });
    expect(first.plan.sourceChanges.map((row) => row.path)).toEqual(["src/value.ts"]);
    expect(first.work).toMatchObject({
      sourceUnitsOwned: 1,
      sourceBytesOwned: E.encode("export const value = 2;\n").length,
      sourceOwnershipStarted: 0,
      sourceHashesStarted: 0,
      sourceTreesStarted: 0,
      sourceTreeBlobHashes: 0,
      assetOwnershipStarted: 0,
      assetHashesStarted: 0,
      assetTreesStarted: 0,
    });
    first.plan.sourceChanges[0]!.targetBytes![0] = 0;
    const retry = await nativeWorkspaceAcceptedInstallationPlanV2({
      captured,
      material: fixture.installationMaterial,
    });
    expect(retry.plan.sourceChanges[0]!.targetBytes).toEqual(E.encode("export const value = 2;\n"));
    expect(retry.plan.targetSources).toBe(first.plan.targetSources);
    await expect(
      nativeWorkspaceAcceptedInstallationPlanV2({
        captured,
        material: Object.freeze({ ...fixture.installationMaterial }) as never,
      }),
    ).rejects.toThrow("history-issued");
  });
  test("reports a failed capture but not a cancelled one", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-capture-endings"),
    }) as unknown as ResolvedDerivationContextV1;
    const current = snapshot(accepted(1, context.id), context);
    const authoring = authoringHarness({ value: current }, current);
    const failed = Object.freeze({
      kind: "transient-failure" as const,
      reason: "file-io" as const,
    });
    const ends = (outcome: NativeWorkspaceCaptureAttemptV2["outcome"]) => {
      const blobs = new MemorySourceBlobStore();
      return createNativeWorkspaceBindingV2({
        lease: lease(),
        snapshotter: {
          captureSavedRevision: vi.fn(async () => ({ outcome, work: CAPTURE_WORK })),
          verifyCurrent: vi.fn(currentVerification),
          close: vi.fn(async () => {}),
        },
        authoring: authoring.authoring,
        recovery: authoring.recovery,
        acceptedSnapshot: async () => current,
        acknowledgements: new MemoryProjectContentAcknowledgementStore(blobs),
        contentBlobs: blobs,
      }).start();
    };

    expect(await ends(Object.freeze({ kind: "cancelled" as const }))).toMatchObject({
      phase: "cancelled",
      diagnostics: [],
    });
    expect(await ends(failed)).toMatchObject({ phase: "held", diagnostics: [failed] });
  });

  test("rebases a retained accepted source and asset roster onto the current workspace for restore", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-restore-context"),
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    }) as unknown as ResolvedDerivationContextV1;
    const originallyCaptured = await revision(1, "export const value = 1;\n");
    const fixture = await acceptedInstallationFixture(
      originallyCaptured,
      "export const value = 1;\n",
      context,
    );
    const current = await revision(
      9,
      "export const value = 9;\n",
      1,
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
        0x0d,
        0x49,
        0x48,
        0x44,
        0x52,
        9,
      ),
    );

    const restored = await nativeWorkspaceAcceptedInstallationPlanV2({
      captured: current,
      material: fixture.installationMaterial,
      restoration: true,
    });

    expect(restored.plan.expectedWorkspaceRevision).toEqual(current.ref);
    expect(restored.plan.sourceChanges).toEqual([
      {
        kind: "source",
        path: "src/value.ts",
        expectedContentHash: current.sources[0]!.contentHash,
        targetContentHash: originallyCaptured.sources[0]!.contentHash,
        targetBytes: E.encode("export const value = 1;\n"),
      },
    ]);
    expect(restored.plan.assetChanges).toEqual([
      {
        kind: "asset",
        path: "public/logo.png",
        expected: {
          contentId: current.assets[0]!.contentId,
          byteLength: current.assets[0]!.byteLength,
          mimeType: current.assets[0]!.mimeType,
        },
        target: null,
      },
    ]);
    expect(restored.plan.deliveryIntent).toEqual(fixture.intent);
  });

  test("acknowledges a zero-write accepted opening from a freshly verified observation gap", async () => {
    const source = admitCompleteCanonicalProjectSource({
      revision: 1,
      files: [
        {
          path: "src/value.ts",
          kind: "module",
          bytes: E.encode("export const value = 1;\n"),
        },
      ],
    });
    const sourceTree = await buildCanonicalProjectSource(source);
    const assetManifest = projectAssetManifestV1({
      revision: 1,
      assetCount: 0,
      totalByteLength: 0,
      root: null,
    });
    const expected = await revision(1, "export const value = 1;\n");
    const observed = await revision(2, "export const value = 1;\n");
    expect(observed.ref.contentId).toBe(expected.ref.contentId);
    const context = Object.freeze({
      id: id("dc1_b3:", "native-zero-write-opening-context"),
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    }) as unknown as ResolvedDerivationContextV1;
    const head = Object.freeze({
      sessionId: "native-zero-write-opening",
      walEpoch: "native-zero-write-opening-epoch",
      seq: 0,
      projectId: id("npr2_b3:", "native-zero-write-opening-project"),
    });
    const acceptedRevisionId = acceptedProjectRevisionIdV2({
      head,
      sourceManifestId: sourceTree.manifest.manifestId,
      projectAssetManifestId: assetManifest.manifestId,
      normalizedProjectRevisionId: head.projectId,
    });
    const intent = projectDeliveryIntentV4({
      revision: 4,
      head,
      sourceManifestId: sourceTree.manifest.manifestId,
      projectAssetManifestId: assetManifest.manifestId,
      content: { kind: "install-required", expectedWorkspaceRevision: expected.ref },
      normalizedProjectRevisionId: head.projectId,
      sourceTarget: sourceTarget(head, acceptedRevisionId),
      clientArtifactId: "client",
      serverArtifactId: "server",
      browserShellRuntimeId: "browser-shell",
      servingContractId: "serving-contract",
    });
    const acceptedRecord = acceptedProjectRevisionV3({
      revision: 3,
      admissionConfiguration: context.admissionConfiguration,
      acceptedRevisionId,
      head,
      sourceManifestId: sourceTree.manifest.manifestId,
      projectAssetManifestId: assetManifest.manifestId,
      derivedManifestId: id("dm2_b3:", "native-zero-write-opening-derived"),
      normalizedProjectRevisionId: head.projectId,
      derivationAuthority: {
        kind: "derivation-context",
        derivationContextId: context.id,
      },
      admission: acceptedAdmissionProofV3({
        revision: 3,
        preparedRevisionId: id("prep3_b3:", "native-zero-write-opening-prepared"),
        assessment: {
          kind: "admission-assessment",
          admissionAssessmentId: id("aa2_b3:", "native-zero-write-opening-assessment"),
        },
      }),
      clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
      serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
      authoredSites: {
        rosterId: id("b3:", "native-zero-write-opening-roster"),
        lineageWitnessIds: [],
      },
      deliveryIntentId: intent.intentId,
    });
    const installationMaterial = issueAcceptedNativeInstallationMaterialV1({
      accepted: acceptedRecord,
      deliveryIntent: intent,
      sourceTree,
      sourceHash: hashByContentId(
        new Map(
          await Promise.all(
            enumerateProjectSource(sourceTree).map(
              async (row) =>
                [
                  row.contentId,
                  await sourceContentHash(
                    source.files.find((file) => file.path === row.path)!.bytes,
                  ),
                ] as const,
            ),
          ),
        ),
      ),
      assetManifestId: assetManifest.manifestId,
      assets: [],
    });
    const current = snapshot(acceptedRecord, context);
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter: capturedSnapshotter(observed),
      authoring: authoringHarness({ value: current }, current).authoring,
      recovery: authoringHarness({ value: current }, current).recovery,
      acceptedSnapshot: async () => current,
      acknowledgements,
      contentBlobs: blobs,
    });
    const installer = { install: vi.fn() };

    expect((await binding.start()).phase).toBe("cold-required");
    const installed = await binding.installAccepted({
      material: installationMaterial,
      installer: installer as never,
    });

    expect(installed.verifiedSynchronization).toBe(true);
    expect(installed.status).toMatchObject({
      phase: "synchronized",
      workspace: observed.ref,
      accepted: { acceptedRecordId: acceptedRecord.acceptedRecordId },
      acknowledgement: { workspace: observed.ref, head },
    });
    expect(installer.install).not.toHaveBeenCalled();

    const gapBlobs = new MemorySourceBlobStore();
    const gapAcknowledgements = new MemoryProjectContentAcknowledgementStore(gapBlobs);
    const gapSnapshotter = capturedSnapshotter(observed);
    vi.mocked(gapSnapshotter.captureSavedRevision).mockResolvedValue({
      outcome: Object.freeze({
        kind: "observation-gap",
        reason: "cursor-lost",
        current: observed,
      }),
      work: CAPTURE_WORK,
    });
    const gapBinding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter: gapSnapshotter,
      authoring: authoringHarness({ value: current }, current).authoring,
      recovery: authoringHarness({ value: current }, current).recovery,
      acceptedSnapshot: async () => current,
      acknowledgements: gapAcknowledgements,
      contentBlobs: gapBlobs,
    });
    expect((await gapBinding.start()).phase).toBe("cold-required");

    const gapInstalled = await gapBinding.installAccepted({
      material: installationMaterial,
      installer: installer as never,
    });
    expect(gapInstalled.verifiedSynchronization).toBe(true);
    expect(gapInstalled.status).toMatchObject({
      phase: "synchronized",
      acknowledgement: { workspace: observed.ref, head },
    });
    expect(gapSnapshotter.verifyCurrent).toHaveBeenCalledWith(observed, expect.any(AbortSignal));
    expect(installer.install).not.toHaveBeenCalled();
    await Promise.all([binding.detach(), gapBinding.detach()]);
  });

  test.each([1, 3])(
    "settles an unacknowledged retained delivery on restart generation %s without writing",
    async (generation) => {
      const context = Object.freeze({
        id: id("dc1_b3:", "native-unacknowledged-restart"),
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      }) as unknown as ResolvedDerivationContextV1;
      const expected = await revision(1, "export const value = 1;\n", 4);
      const restarted = await revision(generation, "export const value = 1;\n", 5);
      const fixture = await acceptedInstallationFixture(
        expected,
        "export const value = 1;\n",
        context,
      );
      const current = snapshot(fixture.acceptedRecord, context);
      const blobs = new MemorySourceBlobStore();
      const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
      const snapshotter = capturedSnapshotter(restarted);
      vi.mocked(snapshotter.captureSavedRevision).mockResolvedValue({
        outcome: Object.freeze({
          kind: "observation-gap",
          reason: "cursor-lost",
          current: restarted,
        }),
        work: CAPTURE_WORK,
      });
      const authoring = authoringHarness({ value: current }, current);
      const binding = createNativeWorkspaceBindingV2({
        lease: lease(5),
        snapshotter,
        authoring: authoring.authoring,
        recovery: authoring.recovery,
        acceptedSnapshot: async () => current,
        acknowledgements,
        contentBlobs: blobs,
      });
      const installer = { install: vi.fn() };
      expect((await binding.start()).phase).toBe("cold-required");
      const settled = await binding.installAccepted({
        material: fixture.installationMaterial,
        installer: installer as never,
      });
      expect(settled).toMatchObject({
        verifiedSynchronization: true,
        installation: null,
        status: {
          phase: "synchronized",
          acknowledgement: { workspace: restarted.ref, head: current.accepted.head },
        },
      });
      expect(await acknowledgements.load(restarted.ref.attachmentId)).toMatchObject({
        workspace: restarted.ref,
      });
      expect(installer.install).not.toHaveBeenCalled();
      expect(authoring.assess).not.toHaveBeenCalled();
      expect(authoring.commit).not.toHaveBeenCalled();
      expect(authoring.recoverNative).not.toHaveBeenCalled();
      expect((await binding.querySynchronization()).outcome).toBe("synchronized");
      await binding.detach();
    },
  );

  test.each([
    "older-incarnation",
    "older-generation",
    "foreign-attachment",
    "changed-source",
    "changed-asset",
    "changed-during-verification",
    "head-before-installation",
    "head-during-verification",
  ])(
    "fresh no-write acknowledgement refuses %s without installing or accepting",
    async (failure) => {
      const context = Object.freeze({
        id: id("dc1_b3:", `native-no-write-negative:${failure}`),
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      }) as unknown as ResolvedDerivationContextV1;
      let expected = await revision(2, "export const value = 1;\n", 4);
      if (failure === "foreign-attachment")
        expected = await canonicalSavedWorkspaceRevisionV2({
          ...expected,
          ref: { ...expected.ref, attachmentId: "another-attachment" },
        });
      const captured = await revision(
        failure === "older-generation" ? 1 : 3,
        failure === "changed-source" ? "export const value = 2;\n" : "export const value = 1;\n",
        failure === "older-incarnation" ? 3 : failure === "older-generation" ? 4 : 5,
        failure === "changed-asset"
          ? Uint8Array.of(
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
              0x0d,
              0x49,
              0x48,
              0x44,
              0x52,
              9,
            )
          : undefined,
      );
      const fixture = await acceptedInstallationFixture(
        expected,
        "export const value = 1;\n",
        context,
      );
      const initial = snapshot(fixture.acceptedRecord, context);
      const current = { value: initial };
      const next = snapshot(accepted(2, context.id), context);
      const blobs = new MemorySourceBlobStore();
      const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
      const snapshotter = capturedSnapshotter(captured);
      vi.mocked(snapshotter.captureSavedRevision).mockResolvedValue({
        outcome: Object.freeze({
          kind: "observation-gap",
          reason: "cursor-lost",
          current: captured,
        }),
        work: CAPTURE_WORK,
      });
      if (failure === "changed-during-verification")
        vi.mocked(snapshotter.verifyCurrent).mockResolvedValue({
          outcome: Object.freeze({ kind: "changed" }),
          work: CAPTURE_WORK,
        });
      if (failure === "head-during-verification")
        vi.mocked(snapshotter.verifyCurrent).mockImplementation(async () => {
          current.value = next;
          return currentVerification();
        });
      const authoring = authoringHarness(current, next);
      const binding = createNativeWorkspaceBindingV2({
        lease: lease(captured.ref.bindingIncarnation),
        snapshotter,
        authoring: authoring.authoring,
        recovery: authoring.recovery,
        acceptedSnapshot: async () => current.value,
        acknowledgements,
        contentBlobs: blobs,
      });
      const installer = { install: vi.fn() };
      expect((await binding.start()).phase).toBe("cold-required");
      if (failure === "head-before-installation") current.value = next;
      const held = await binding.installAccepted({
        material: fixture.installationMaterial,
        installer: installer as never,
      });
      expect(held.verifiedSynchronization).toBe(false);
      // Only a folder change after the exact acknowledgement is a newer save rather than a hold.
      expect(held.workspaceAdvanced).toBe(failure === "changed-during-verification");
      expect(held.status.phase).toBe(
        failure === "head-before-installation" ? "stale" : "acknowledgement-required",
      );
      // A newer save is no fault: it reports no diagnostic, so it is never logged as KST_PROJECT_HOST_OPERATION_FAILED.
      if (failure === "changed-during-verification") expect(held.status.diagnostics).toEqual([]);
      expect(installer.install).not.toHaveBeenCalled();
      expect(authoring.assess).not.toHaveBeenCalled();
      expect(authoring.commit).not.toHaveBeenCalled();
      expect(authoring.recoverNative).not.toHaveBeenCalled();
      if (failure !== "changed-during-verification" && failure !== "head-during-verification") {
        expect(await acknowledgements.load(captured.ref.attachmentId)).toBeNull();
      }
      await binding.detach();
    },
  );

  test.each(["acknowledged", "unacknowledged"] as const)(
    "never installs over other restart content; it is a newer save only when the head is %s",
    async (state) => {
      const context = Object.freeze({
        id: id("dc1_b3:", `native-restart-newer-save:${state}`),
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      }) as unknown as ResolvedDerivationContextV1;
      const installed = await revision(1, "export const value = 1;\n", 4);
      const saved = await revision(1, "export const value = 2;\n", 5);
      const fixture = await acceptedInstallationFixture(
        installed,
        "export const value = 1;\n",
        context,
      );
      const current = snapshot(fixture.acceptedRecord, context);
      const blobs = new MemorySourceBlobStore();
      const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
      if (state === "acknowledged") {
        await acknowledged(acknowledgements, blobs, installed, current.accepted.head);
      }
      const snapshotter = capturedSnapshotter(saved);
      vi.mocked(snapshotter.captureSavedRevision).mockResolvedValue({
        outcome: Object.freeze({ kind: "observation-gap", reason: "cursor-lost", current: saved }),
        work: CAPTURE_WORK,
      });
      const authoring = authoringHarness({ value: current }, current);
      const binding = createNativeWorkspaceBindingV2({
        lease: lease(5),
        snapshotter,
        authoring: authoring.authoring,
        recovery: authoring.recovery,
        acceptedSnapshot: async () => current,
        acknowledgements,
        contentBlobs: blobs,
      });
      const installer = { install: vi.fn() };
      await binding.start();
      // Restart recovery completes when delivery installs, before authoring observes the save.
      authoring.recoverNative.mockResolvedValue({
        outcome: Object.freeze({
          kind: "recovered" as const,
          facts: Object.freeze({
            kind: "native-reconciliation" as const,
            acceptedFacts: Object.freeze({
              projectFactSnapshotId: id("b3:", "restart-newer-save-accepted-facts"),
              derivationContextId: context.id,
            }),
            acknowledgedContentFacts: Object.freeze({
              projectFactSnapshotId: id("b3:", "restart-newer-save-acknowledged-facts"),
              derivationContextId: context.id,
            }),
          }),
        }),
        work: EMPTY_RECOVERY_WORK,
      });
      const attempt = await binding.installAccepted({
        material: fixture.installationMaterial,
        installer: installer as never,
      });
      expect(attempt).toMatchObject({
        verifiedSynchronization: false,
        workspaceAdvanced: state === "acknowledged",
        installation: null,
        status: { phase: "acknowledgement-required" },
      });
      expect(installer.install).not.toHaveBeenCalled();
      await binding.detach();
    },
  );

  test("acknowledges a revision with the acknowledged content below a newer save and reconciles the save on it", async () => {
    // A library swap admits the accepted source under a new derivation context while a save is
    // in flight: the save went stale, and the swap's revision changes no content.
    const context = Object.freeze({
      id: id("dc1_b3:", "native-same-content-successor"),
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    }) as unknown as ResolvedDerivationContextV1;
    const acknowledgedRevision = await revision(1, "export const value = 1;\n", 5);
    const saved = await revision(2, "export const value = 2;\n", 5);
    const fixture = await acceptedInstallationFixture(
      acknowledgedRevision,
      "export const value = 1;\n",
      context,
    );
    const current = snapshot(fixture.acceptedRecord, context);
    const priorHead = Object.freeze({
      ...fixture.acceptedRecord.head,
      seq: 0,
      projectId: id("npr2_b3:", "native-same-content-prior-project"),
    });
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, acknowledgedRevision, priorHead);
    const authoring = authoringHarness({ value: current }, current);
    authoring.assess.mockResolvedValue({
      kind: "stale",
      stage: "basis",
      work: EMPTY_AUTHORING_WORK,
    });
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(5),
      snapshotter: capturedSnapshotter(saved),
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current,
      acknowledgements,
      contentBlobs: blobs,
    });
    // A stale basis is transient: it holds nothing and reports no host failure.
    expect(await binding.start()).toMatchObject({ phase: "stale", diagnostics: [] });
    expect(authoring.assess.mock.calls[0]![0].contentAcknowledgement.head).toEqual(priorHead);

    const installer = { install: vi.fn() };
    const attempt = await binding.installAccepted({
      material: fixture.installationMaterial,
      installer: installer as never,
    });
    expect(attempt).toMatchObject({
      verifiedSynchronization: false,
      workspaceAdvanced: true,
      installation: null,
      status: {
        phase: "acknowledgement-required",
        workspace: saved.ref,
        acknowledgement: { workspace: acknowledgedRevision.ref, head: fixture.acceptedRecord.head },
        diagnostics: [],
      },
    });
    expect(installer.install).not.toHaveBeenCalled();
    expect(await acknowledgements.load("native-attachment")).toMatchObject({
      workspace: acknowledgedRevision.ref,
      head: fixture.acceptedRecord.head,
    });
    // The newer save is assessed again, now on the new head.
    await binding.refresh();
    expect(authoring.assess.mock.calls.length).toBeGreaterThanOrEqual(2);
    const reconciled = authoring.assess.mock.calls.at(-1)![0];
    expect(reconciled.contentAcknowledgement.head).toEqual(fixture.acceptedRecord.head);
    expect(reconciled.workspaceRevision.sources[0]!.bytes).toEqual(saved.sources[0]!.bytes);
    await binding.detach();
  });

  test("never installs over a save below an acknowledged head, even when the plan expects that capture", async () => {
    // A start's configuration successor keeps the accepted source while the folder gained files, and
    // its delivery intent expects that capture. Its first attempt moved the acknowledgement here.
    const context = Object.freeze({
      id: id("dc1_b3:", "native-acknowledged-head-save"),
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    }) as unknown as ResolvedDerivationContextV1;
    const acknowledgedRevision = await revision(1, "export const value = 1;\n", 5);
    const saved = await revision(2, "export const value = 2;\n", 5);
    const fixture = await acceptedInstallationFixture(saved, "export const value = 1;\n", context);
    const current = snapshot(fixture.acceptedRecord, context);
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, acknowledgedRevision, fixture.acceptedRecord.head);
    const authoring = authoringHarness({ value: current }, current);
    authoring.assess.mockResolvedValue({
      kind: "stale",
      stage: "basis",
      work: EMPTY_AUTHORING_WORK,
    });
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(5),
      snapshotter: capturedSnapshotter(saved),
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current,
      acknowledgements,
      contentBlobs: blobs,
    });
    await binding.start();

    const installer = { install: vi.fn() };
    const attempt = await binding.installAccepted({
      material: fixture.installationMaterial,
      installer: installer as never,
    });
    expect(attempt).toMatchObject({ workspaceAdvanced: true, installation: null });
    expect(installer.install).not.toHaveBeenCalled();
    await binding.detach();
  });

  test.each([true, false])(
    "installs a held start's repair over the capture a paused binding adopted, without writing (adopted %s)",
    async (adopt) => {
      // A held start: the binding started on the refused folder and paused. The person's repair
      // was captured apart from it and committed as the head, whose intent expects that capture.
      // Paused refreshes never replace the fence, so only the adopted capture lets installation
      // acknowledge the folder; otherwise it holds and writes nothing.
      const context = Object.freeze({
        id: id("dc1_b3:", `native-adopted-repair-${String(adopt)}`),
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      }) as unknown as ResolvedDerivationContextV1;
      const refused = await revision(2, "export const value = 'refused';\n");
      const repair = await revision(4, "export const value = 2;\n");
      const fixture = await acceptedInstallationFixture(
        repair,
        "export const value = 2;\n",
        context,
      );
      const current = snapshot(fixture.acceptedRecord, context);
      const head = fixture.acceptedRecord.head;
      const predecessor = Object.freeze({
        ...head,
        seq: head.seq - 1,
        projectId: id("npr2_b3:", "native-adopted-repair-prior"),
      });
      const blobs = new MemorySourceBlobStore();
      const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
      await acknowledged(
        acknowledgements,
        blobs,
        await revision(1, "export const value = 1;\n"),
        predecessor,
      );
      const authoring = authoringHarness({ value: current }, current);
      authoring.assess.mockResolvedValue({
        kind: "stale",
        stage: "basis",
        work: EMPTY_AUTHORING_WORK,
      });
      const binding = createNativeWorkspaceBindingV2({
        lease: lease(),
        snapshotter: capturedSnapshotter(refused),
        authoring: authoring.authoring,
        recovery: authoring.recovery,
        acceptedSnapshot: async () => current,
        acknowledgements,
        contentBlobs: blobs,
      });
      await binding.start();
      binding.pause();
      if (adopt) {
        expect(await binding.adoptAdmittedCapture(repair)).toMatchObject({
          phase: "paused",
          workspace: repair.ref,
        });
      }

      const installer = { install: vi.fn() };
      const attempt = await binding.installAccepted({
        material: fixture.installationMaterial,
        installer: installer as never,
      });
      expect(installer.install).not.toHaveBeenCalled();
      if (adopt) {
        expect(attempt).toMatchObject({
          status: { acknowledgement: { workspace: repair.ref, head } },
        });
      } else {
        expect(attempt).toMatchObject({
          installation: null,
          status: { workspace: refused.ref, acknowledgement: { head: predecessor } },
        });
      }
      await binding.detach();
    },
  );

  test.each([
    ["acknowledged", "predecessor", true],
    // A save after the earlier revision's acknowledgement is not acknowledged content.
    ["saved", "predecessor", false],
    // An acknowledgement of another history, or of a head after this one, proves nothing here.
    ["acknowledged", "other-session", false],
    ["acknowledged", "other-epoch", false],
    ["acknowledged", "later", false],
    // The acknowledged content at a later generation is the same content captured again (BUGS #1564).
    ["later-generation", "predecessor", true],
    // A capture of another binding incarnation (a restart) is not this binding's folder history.
    ["other-incarnation", "predecessor", false],
    // An acknowledgement of the plan's own head is the head's installation, not an earlier one.
    ["acknowledged", "same", false],
  ] as const)(
    "installs over an earlier revision installed after its intent bound the folder (folder %s, acknowledged head %s)",
    async (folder, ackHead, installs) => {
      // An agent's next save is built while its previous revision's installation is still running:
      // its intent binds the folder before that installation, which then lands and is acknowledged.
      const context = Object.freeze({
        id: id("dc1_b3:", `native-installed-since-precondition-${folder}-${ackHead}`),
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      }) as unknown as ResolvedDerivationContextV1;
      const bound = await revision(1, "export const value = 1;\n");
      const installedEarlier = await revision(2, "export const value = 2;\n");
      const folderRevision = {
        acknowledged: installedEarlier,
        saved: await revision(3, "export const value = 9;\n"),
        "later-generation": await revision(3, "export const value = 2;\n"),
        "other-incarnation": await revision(2, "export const value = 2;\n", 2),
      }[folder];
      // Another incarnation's capture is acknowledged as such; the other folders follow the earlier
      // installation's acknowledgement.
      const acknowledgedRevision =
        folder === "other-incarnation" ? folderRevision : installedEarlier;
      const target = await revision(4, "export const value = 3;\n");
      const fixture = await acceptedInstallationFixture(
        bound,
        "export const value = 3;\n",
        context,
      );
      const current = snapshot(fixture.acceptedRecord, context);
      const head = fixture.acceptedRecord.head;
      // The real predecessor: the same session and WAL epoch, the sequence before. `projectId` is
      // each revision's own normalized id.
      const predecessor = Object.freeze({
        ...head,
        seq: head.seq - 1,
        projectId: id("npr2_b3:", "native-installed-since-precondition-prior"),
      });
      const acknowledgedHead = {
        predecessor,
        "other-session": Object.freeze({ ...predecessor, sessionId: "other-session" }),
        "other-epoch": Object.freeze({ ...predecessor, walEpoch: "other-epoch" }),
        later: Object.freeze({ ...predecessor, seq: head.seq + 1 }),
        same: head,
      }[ackHead];
      const blobs = new MemorySourceBlobStore();
      const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
      await acknowledged(acknowledgements, blobs, acknowledgedRevision, acknowledgedHead);
      const authoring = authoringHarness({ value: current }, current);
      authoring.assess.mockResolvedValue({
        kind: "stale",
        stage: "basis",
        work: EMPTY_AUTHORING_WORK,
      });
      const captures = [folderRevision, target];
      const snapshotter: NativeWorkspaceSnapshotterV2 = {
        captureSavedRevision: vi.fn(async () => ({
          outcome: Object.freeze({
            kind: "captured" as const,
            revision: captures.length > 1 ? captures.shift()! : captures[0]!,
          }),
          work: CAPTURE_WORK,
        })),
        verifyCurrent: vi.fn(currentVerification),
        close: vi.fn(async () => {}),
      };
      const binding = createNativeWorkspaceBindingV2({
        lease: lease(folderRevision.ref.bindingIncarnation),
        snapshotter,
        authoring: authoring.authoring,
        recovery: authoring.recovery,
        acceptedSnapshot: async () => current,
        acknowledgements,
        contentBlobs: blobs,
      });
      await binding.start();
      const installer = {
        install: vi.fn(async (_plan: Parameters<NativeWorkspaceContentInstallerV2["install"]>[0]) =>
          Object.freeze({
            kind: "installed" as const,
            receipts: Object.freeze([
              { canonicalPath: "src/value.ts", savedVersion: "installed-target" },
            ]),
          }),
        ),
      };
      const attempt = await binding.installAccepted({
        material: fixture.installationMaterial,
        installer,
      });
      if (!installs) {
        expect(attempt).toMatchObject({
          installation: null,
          status: { phase: "acknowledgement-required" },
        });
        expect(installer.install).not.toHaveBeenCalled();
      } else {
        expect(attempt).toMatchObject({
          verifiedSynchronization: true,
          status: {
            phase: "synchronized",
            workspace: target.ref,
            acknowledgement: { workspace: target.ref, head },
          },
        });
        expect(installer.install).toHaveBeenCalledOnce();
        expect(installer.install.mock.calls[0]![0]).toMatchObject({
          expectedWorkspaceRevision: folderRevision.ref,
        });
      }
      await binding.detach();
    },
  );

  describe("a revision installed over the folder an earlier installation left (BUGS #1564)", () => {
    // An agent's save (revision 1) is installed; the next revision restores revision 0's content.
    const before = "export const value = 0;\n";
    const agent = "export const value = 7;\n";
    const setup = async (
      label: string,
      folderAfterInstall: "same-content" | "user-edit" | "unread",
      failFirstAdvance = false,
    ) => {
      const context = Object.freeze({
        id: id("dc1_b3:", `native-earlier-installation-${label}`),
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      }) as unknown as ResolvedDerivationContextV1;
      const opened = await revision(1, before);
      const installed = await revision(2, agent);
      const later = {
        // The watcher sees the installation's own write again, under a new generation.
        "same-content": await revision(3, agent),
        "user-edit": await revision(3, "export const value = 9;\n"),
        unread: installed,
      }[folderAfterInstall];
      const restored = await revision(4, before);
      const first = await acceptedInstallationFixture(opened, agent, context, {}, 1);
      // The restore's intent bound the folder before revision 1's installation landed.
      const second = await acceptedInstallationFixture(opened, before, context, {}, 2);
      const current = { value: snapshot(first.acceptedRecord, context) };
      const priorHead = Object.freeze({
        ...first.acceptedRecord.head,
        seq: 0,
        projectId: id("npr2_b3:", `native-earlier-installation-prior-${label}`),
      });
      const blobs = new MemorySourceBlobStore();
      const store = new MemoryProjectContentAcknowledgementStore(blobs);
      await acknowledged(store, blobs, opened, priorHead);
      let failAdvance = failFirstAdvance;
      const acknowledgements: ProjectContentAcknowledgementStore = {
        load: (attachmentId) => store.load(attachmentId),
        advance: async (expected, next) => {
          if (failAdvance) {
            failAdvance = false;
            throw new Error("acknowledgement write failed");
          }
          return store.advance(expected, next);
        },
      };
      const authoring = authoringHarness(current, current.value);
      authoring.assess.mockResolvedValue({
        kind: "stale",
        stage: "basis",
        work: EMPTY_AUTHORING_WORK,
      });
      const captures = [opened, installed, ...(later === installed ? [] : [later]), restored];
      const snapshotter: NativeWorkspaceSnapshotterV2 = {
        captureSavedRevision: vi.fn(async () => ({
          outcome: Object.freeze({
            kind: "captured" as const,
            revision: captures.length > 1 ? captures.shift()! : captures[0]!,
          }),
          work: CAPTURE_WORK,
        })),
        verifyCurrent: vi.fn(currentVerification),
        close: vi.fn(async () => {}),
      };
      const binding = createNativeWorkspaceBindingV2({
        lease: lease(),
        snapshotter,
        authoring: authoring.authoring,
        recovery: authoring.recovery,
        acceptedSnapshot: async () => current.value,
        acknowledgements,
        contentBlobs: blobs,
      });
      await binding.start();
      // As the folder installer does, it writes only over the workspace the binding reports.
      const installer = {
        install: vi.fn(async (plan: Parameters<NativeWorkspaceContentInstallerV2["install"]>[0]) =>
          binding.status().workspace === null ||
          JSON.stringify(binding.status().workspace) ===
            JSON.stringify(plan.expectedWorkspaceRevision)
            ? Object.freeze({
                kind: "installed" as const,
                receipts: Object.freeze([
                  { canonicalPath: "src/value.ts", savedVersion: "installed-target" },
                ]),
              })
            : Object.freeze({ kind: "stale" as const }),
        ),
      };
      const firstAttempt = await binding.installAccepted({
        material: first.installationMaterial,
        installer,
      });
      // The restore is accepted; a capture of the folder follows before its delivery.
      current.value = snapshot(second.acceptedRecord, context);
      if (later !== installed) await binding.refresh();
      const secondAttempt = await binding.installAccepted({
        material: second.installationMaterial,
        installer,
      });
      return {
        binding,
        installer,
        store,
        firstAttempt,
        secondAttempt,
        opened,
        installed,
        later,
        restored,
        first,
        second,
      };
    };

    test("a capture of the installed content under a newer generation installs the restore", async () => {
      const run = await setup("same-content", "same-content");
      expect(run.firstAttempt).toMatchObject({
        verifiedSynchronization: true,
        status: { acknowledgement: { workspace: run.installed.ref } },
      });
      expect(run.secondAttempt).toMatchObject({
        verifiedSynchronization: true,
        workspaceAdvanced: false,
        status: {
          phase: "synchronized",
          workspace: run.restored.ref,
          acknowledgement: { workspace: run.restored.ref, head: run.second.acceptedRecord.head },
          diagnostics: [],
        },
      });
      expect(run.installer.install).toHaveBeenCalledTimes(2);
      expect(run.installer.install.mock.calls[1]![0]).toMatchObject({
        expectedWorkspaceRevision: run.later.ref,
      });
      await run.binding.detach();
    });

    test("an installation whose acknowledgement did not land is no newer save: the restore installs over it", async () => {
      const run = await setup("unacknowledged", "unread", true);
      // The acknowledgement still names revision 0, whose content the restore targets.
      expect(run.firstAttempt).toMatchObject({
        verifiedSynchronization: false,
        status: { phase: "held", acknowledgement: { workspace: run.opened.ref } },
      });
      expect(run.secondAttempt).toMatchObject({
        verifiedSynchronization: true,
        workspaceAdvanced: false,
        status: {
          phase: "synchronized",
          workspace: run.restored.ref,
          acknowledgement: { workspace: run.restored.ref, head: run.second.acceptedRecord.head },
        },
      });
      expect(run.installer.install).toHaveBeenCalledTimes(2);
      expect(run.installer.install.mock.calls[1]![0]).toMatchObject({
        expectedWorkspaceRevision: run.installed.ref,
      });
      await run.binding.detach();
    });

    test("a user edit after the installation is never installed over", async () => {
      const run = await setup("user-edit", "user-edit");
      expect(run.secondAttempt).toMatchObject({
        verifiedSynchronization: false,
        installation: null,
        status: {
          phase: "acknowledgement-required",
          workspace: run.later.ref,
          diagnostics: [{ code: "KST_SOURCE_INSTALL_HELD" }],
        },
      });
      expect(run.installer.install).toHaveBeenCalledOnce();
      // The acknowledgement keeps the installation, under which the edit is reconciled.
      expect(await run.store.load("native-attachment")).toMatchObject({
        workspace: run.installed.ref,
        head: run.first.acceptedRecord.head,
      });
      await run.binding.detach();
    });
  });

  describe("an installation compares the folder only with the newest content the binding knows it holds", () => {
    // Revision 0 (A) is acknowledged; the agent's revision 1 (B) is installed next.
    const textA = "export const value = 0;\n";
    const textB = "export const value = 7;\n";
    const textC = "export const value = 5;\n";
    const harness = async (label: string, opened: SavedWorkspaceRevisionV2) => {
      const context = Object.freeze({
        id: id("dc1_b3:", `native-newest-known-${label}`),
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      }) as unknown as ResolvedDerivationContextV1;
      const first = await acceptedInstallationFixture(opened, textB, context, {}, 1);
      const current = { value: snapshot(first.acceptedRecord, context) };
      const headAt = (seq: number) =>
        Object.freeze({
          ...first.acceptedRecord.head,
          seq,
          projectId: id("npr2_b3:", `native-newest-known-${label}:${seq}`),
        });
      const blobs = new MemorySourceBlobStore();
      const store = new MemoryProjectContentAcknowledgementStore(blobs);
      await acknowledged(store, blobs, opened, headAt(0));
      const failing = { advance: false };
      const acknowledgements: ProjectContentAcknowledgementStore = {
        load: (attachmentId) => store.load(attachmentId),
        advance: async (expected, next) => {
          if (failing.advance) {
            failing.advance = false;
            throw new Error("acknowledgement write failed");
          }
          return store.advance(expected, next);
        },
      };
      const authoring = authoringHarness(current, current.value);
      authoring.assess.mockResolvedValue({
        kind: "stale",
        stage: "basis",
        work: EMPTY_AUTHORING_WORK,
      });
      // The folder's next captures, in order; the last one repeats.
      const captures: SavedWorkspaceRevisionV2[] = [];
      let folder = opened;
      const snapshotter: NativeWorkspaceSnapshotterV2 = {
        captureSavedRevision: vi.fn(async () => {
          folder = captures.shift() ?? folder;
          return {
            outcome: Object.freeze({ kind: "captured" as const, revision: folder }),
            work: CAPTURE_WORK,
          };
        }),
        verifyCurrent: vi.fn(currentVerification),
        close: vi.fn(async () => {}),
      };
      const binding = createNativeWorkspaceBindingV2({
        lease: lease(),
        snapshotter,
        authoring: authoring.authoring,
        recovery: authoring.recovery,
        acceptedSnapshot: async () => current.value,
        acknowledgements,
        contentBlobs: blobs,
      });
      await binding.start();
      // As the folder installer does: it writes only over the workspace the binding reports, and
      // reports each write before it starts. `partial` stops after the first write; `throws` fails
      // before its `rename`, so nothing lands.
      const outcome = { partial: false, throws: false };
      const installer = {
        install: vi.fn(
          async (
            plan: Parameters<NativeWorkspaceContentInstallerV2["install"]>[0],
            _signal: AbortSignal,
            observe: Parameters<NativeWorkspaceContentInstallerV2["install"]>[2],
          ) => {
            const workspace = binding.status().workspace;
            if (
              workspace !== null &&
              JSON.stringify(workspace) !== JSON.stringify(plan.expectedWorkspaceRevision)
            ) {
              return Object.freeze({ kind: "stale" as const });
            }
            observe("mutation-started");
            if (outcome.throws) throw new Error("rename failed");
            if (outcome.partial) {
              return Object.freeze({
                kind: "partial" as const,
                receipts: Object.freeze([]),
                remaining: Object.freeze(["src/value.ts"]),
              });
            }
            observe("mutation-completed", 24);
            return Object.freeze({
              kind: "installed" as const,
              receipts: Object.freeze([
                { canonicalPath: "src/value.ts", savedVersion: "installed-target" },
              ]),
            });
          },
        ),
      };
      const install = (fixture: Awaited<ReturnType<typeof acceptedInstallationFixture>>) => {
        current.value = snapshot(fixture.acceptedRecord, context);
        return binding.installAccepted({ material: fixture.installationMaterial, installer });
      };
      const accept = (expected: SavedWorkspaceRevisionV2, text: string, seq: number) =>
        acceptedInstallationFixture(expected, text, context, {}, seq);
      return {
        binding,
        authoring,
        installer,
        store,
        blobs,
        failing,
        outcome,
        captures,
        first,
        headAt,
        install,
        accept,
      };
    };
    const held = {
      verifiedSynchronization: false,
      installation: null,
      status: {
        phase: "acknowledgement-required",
        diagnostics: [{ code: "KST_SOURCE_INSTALL_HELD" }],
      },
    };

    test("an earlier installation counts for nothing once a later save is acknowledged", async () => {
      const opened = await revision(1, textA);
      const run = await harness("stale-installation", opened);
      const installed = await revision(2, textB);
      run.captures.push(installed);
      expect(await run.install(run.first)).toMatchObject({ verifiedSynchronization: true });
      // The user's save D is reconciled as revision 3 and acknowledged.
      const saved = await revision(3, "export const value = 9;\n");
      await acknowledged(
        run.store,
        run.blobs,
        saved,
        run.headAt(3),
        await run.store.load("native-attachment"),
      );
      // Revision 5 was built on D; the user undoes back to B before its delivery.
      const undone = await revision(4, textB);
      run.captures.push(undone);
      await run.binding.refresh();
      expect(await run.install(await run.accept(saved, textC, 5))).toMatchObject(held);
      expect(run.installer.install).toHaveBeenCalledOnce();
      await run.binding.detach();
    });

    test("a hand revert to the acknowledged content while an installation is unacknowledged is a save", async () => {
      const opened = await revision(1, textA);
      const run = await harness("revert-before-acknowledgement", opened);
      const installed = await revision(2, textB);
      run.captures.push(installed);
      run.failing.advance = true;
      expect(await run.install(run.first)).toMatchObject({ status: { phase: "held" } });
      // The user reverts B by hand to A, the content the acknowledgement still names.
      const reverted = await revision(3, textA);
      run.captures.push(reverted);
      await run.binding.refresh();
      // The installation is acknowledged first, so the revert is reconciled as a save against B.
      expect(await run.store.load("native-attachment")).toMatchObject({
        workspace: installed.ref,
        head: run.first.acceptedRecord.head,
      });
      expect(run.authoring.assess).toHaveBeenCalledOnce();
      expect(run.authoring.assess.mock.calls[0]![0]).toMatchObject({
        workspaceRevision: { ref: reverted.ref },
        contentAcknowledgement: { workspace: installed.ref },
      });
      expect(await run.install(await run.accept(installed, textC, 2))).toMatchObject(held);
      expect(run.installer.install).toHaveBeenCalledOnce();
      await run.binding.detach();
    });

    const partialInstallation = async (label: string) => {
      const opened = await revision(1, textA);
      const run = await harness(label, opened);
      run.outcome.partial = true;
      // The first write landed before the installation stopped.
      const partial = await revision(2, textB);
      run.captures.push(partial);
      expect(await run.install(run.first)).toMatchObject({
        verifiedSynchronization: false,
        status: { phase: "acknowledgement-required", workspace: partial.ref },
      });
      run.outcome.partial = false;
      return { run, opened };
    };

    test("after a landed partial installation, a hand restore to the acknowledged content holds, coded", async () => {
      const { run, opened } = await partialInstallation("partial-then-restore");
      const restored = await revision(3, textA);
      run.captures.push(restored);
      // Reconciling it against the acknowledgement would read no change and install the head.
      expect(await run.binding.refresh()).toMatchObject({
        phase: "held",
        workspace: restored.ref,
        diagnostics: [
          {
            code: "KST_SOURCE_INSTALL_HELD",
            repair: { params: { path: "src/value.ts", reason: "partial" } },
          },
        ],
      });
      expect(run.authoring.assess).not.toHaveBeenCalled();
      expect(await run.install(await run.accept(opened, textC, 2))).toMatchObject(held);
      expect(run.installer.install).toHaveBeenCalledOnce();
      await run.binding.detach();
    });

    test("after a landed partial installation, an edit to other content is reconciled as a save", async () => {
      const { run, opened } = await partialInstallation("partial-then-edit");
      const edited = await revision(3, "export const value = 9;\n");
      run.captures.push(edited);
      await run.binding.refresh();
      expect(run.authoring.assess).toHaveBeenCalledOnce();
      expect(run.authoring.assess.mock.calls[0]![0]).toMatchObject({
        workspaceRevision: { ref: edited.ref },
      });
      expect(await run.install(await run.accept(opened, textC, 2))).toMatchObject(held);
      expect(run.installer.install).toHaveBeenCalledOnce();
      await run.binding.detach();
    });

    test("a write that failed before it landed leaves the binding free to install", async () => {
      const opened = await revision(1, textA);
      const run = await harness("failed-before-rename", opened);
      run.outcome.throws = true;
      // The watcher sees the folder again, unchanged, under a new generation.
      const unchanged = await revision(2, textA);
      run.captures.push(unchanged);
      expect(await run.install(run.first)).toMatchObject({
        verifiedSynchronization: false,
        status: { phase: "held", workspace: unchanged.ref },
      });
      run.outcome.throws = false;
      await run.binding.refresh();
      const installed = await revision(3, textB);
      run.captures.push(installed);
      expect(await run.install(run.first)).toMatchObject({
        verifiedSynchronization: true,
        status: { phase: "synchronized", workspace: installed.ref },
      });
      expect(run.installer.install).toHaveBeenCalledTimes(2);
      expect(run.installer.install.mock.calls[1]![0]).toMatchObject({
        expectedWorkspaceRevision: unchanged.ref,
      });
      await run.binding.detach();
    });

    test("a revert to the acknowledged content clears the hold the reverted save left", async () => {
      const opened = await revision(1, textA);
      const run = await harness("revert-clears-hold", opened);
      const installed = await revision(2, textB);
      run.captures.push(installed);
      expect(await run.install(run.first)).toMatchObject({ verifiedSynchronization: true });
      // The restore (revision 2) was bound to A before the installation; the user edits B.
      const restore = await run.accept(opened, textA, 2);
      const edited = await revision(3, "export const value = 9;\n");
      run.captures.push(edited);
      await run.binding.refresh();
      expect(await run.install(restore)).toMatchObject(held);
      // The user reverts the edit: the folder holds B again, which is acknowledged.
      const reverted = await revision(4, textB);
      const restoredFolder = await revision(5, textA);
      run.captures.push(reverted, restoredFolder);
      const refreshed = await run.binding.refresh();
      expect(refreshed).toMatchObject({
        phase: "acknowledgement-required",
        workspace: reverted.ref,
        diagnostics: [],
      });
      expect(await run.install(restore)).toMatchObject({
        verifiedSynchronization: true,
        status: { phase: "synchronized", workspace: restoredFolder.ref },
      });
      expect(run.installer.install).toHaveBeenCalledTimes(2);
      await run.binding.detach();
    });
  });

  test("a folder save advances its acknowledgement once; the delivery's source step only verifies", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-single-advance"),
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    }) as unknown as ResolvedDerivationContextV1;
    const previous = await revision(1, "export const value = 1;\n");
    const saved = await revision(2, "export const value = 2;\n");
    const fixture = await acceptedInstallationFixture(saved, "export const value = 2;\n", context);
    const before = snapshot(
      Object.freeze({
        ...accepted(0, context.id),
        head: Object.freeze({ ...fixture.acceptedRecord.head, seq: 0 }),
      }),
      context,
    );
    const after = snapshot(fixture.acceptedRecord, context);
    const current = { value: before };
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, previous, before.accepted.head);
    const gate = deferred();
    const entered = deferred();
    const realAdvance = acknowledgements.advance.bind(acknowledgements);
    const advance = vi
      .spyOn(acknowledgements, "advance")
      .mockImplementation(async (expected, next) => {
        entered.resolve();
        await gate.promise;
        return realAdvance(expected, next);
      });
    const authoring = authoringHarness(current, after);
    const snapshotter = capturedSnapshotter(saved);
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter,
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });

    const started = binding.start();
    await entered.promise;
    // The source step of the delivery queues behind the post-commit acknowledgement.
    const installer = { install: vi.fn() };
    let installed = false;
    const installing = binding
      .installAccepted({ material: fixture.installationMaterial, installer: installer as never })
      .finally(() => {
        installed = true;
      });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(installed).toBe(false);
    const verifiedBefore = vi.mocked(snapshotter.verifyCurrent).mock.calls.length;
    gate.resolve();
    expect(await started).toMatchObject({
      phase: "synchronized",
      acknowledgement: { workspace: saved.ref, head: fixture.acceptedRecord.head },
    });
    expect(authoring.commit).toHaveBeenCalledOnce();
    const attempt = await installing;
    expect(attempt).toMatchObject({
      verifiedSynchronization: true,
      installation: null,
      status: {
        phase: "synchronized",
        acknowledgement: { workspace: saved.ref, head: fixture.acceptedRecord.head },
      },
    });
    expect(advance).toHaveBeenCalledOnce();
    // One scan after the advance (post-commit settlement) and one in the source step.
    expect(vi.mocked(snapshotter.verifyCurrent).mock.calls.length).toBe(verifiedBefore + 2);
    expect(installer.install).not.toHaveBeenCalled();

    // A save that lands between commit and the source step ends the source step
    // acknowledgement-required; the binding reconciles it on its next refresh.
    vi.mocked(snapshotter.verifyCurrent).mockResolvedValueOnce({
      outcome: Object.freeze({ kind: "changed" as const }),
      work: CAPTURE_WORK,
    } as never);
    const changed = await binding.installAccepted({
      material: fixture.installationMaterial,
      installer: installer as never,
    });
    expect(changed).toMatchObject({
      verifiedSynchronization: false,
      workspaceAdvanced: true,
      status: { phase: "acknowledgement-required", diagnostics: [] },
    });
    expect(advance).toHaveBeenCalledOnce();
    await binding.detach();
  });

  test.each(["advanced", "refused"] as const)(
    "publishes the accepted record before its acknowledgement settles (%s)",
    async (outcome) => {
      const context = Object.freeze({
        id: id("dc1_b3:", `native-accepted-before-ack-${outcome}`),
      }) as unknown as ResolvedDerivationContextV1;
      const first = snapshot(accepted(1, context.id), context);
      const second = snapshot(accepted(2, context.id), context);
      const current = { value: first };
      const previous = await revision(1, "export const value = 1;\n");
      const saved = await revision(2, "export const value = 2;\n");
      const blobs = new MemorySourceBlobStore();
      const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
      const prior = await acknowledged(acknowledgements, blobs, previous, first.accepted.head);
      const gate = deferred();
      const entered = deferred();
      const advance = acknowledgements.advance.bind(acknowledgements);
      vi.spyOn(acknowledgements, "advance").mockImplementation(async (expected, next) => {
        entered.resolve();
        await gate.promise;
        return outcome === "advanced"
          ? advance(expected, next)
          : Object.freeze({ kind: "stale-expected" as const });
      });
      const authoring = authoringHarness(current, second);
      const binding = createNativeWorkspaceBindingV2({
        lease: lease(),
        snapshotter: capturedSnapshotter(saved),
        authoring: authoring.authoring,
        recovery: authoring.recovery,
        acceptedSnapshot: async () => current.value,
        acknowledgements,
        contentBlobs: blobs,
      });
      const published: NativeWorkspaceBindingStatusV2[] = [];
      binding.subscribe((status) => published.push(status));

      const started = binding.start();
      await entered.promise;
      // Accepted, acknowledgement pending: the record is observable and nothing claims synchronization.
      expect(binding.status()).toMatchObject({
        phase: "assessing",
        workspace: saved.ref,
        accepted: { acceptedRecordId: second.accepted.acceptedRecordId },
        acknowledgement: { workspace: previous.ref, head: first.accepted.head },
        diagnostics: [],
      });
      gate.resolve();
      const settled = await started;
      if (outcome === "advanced") {
        expect(settled).toMatchObject({
          phase: "synchronized",
          workspace: saved.ref,
          accepted: { acceptedRecordId: second.accepted.acceptedRecordId },
          acknowledgement: { workspace: saved.ref, head: second.accepted.head },
          diagnostics: [],
        });
      } else {
        expect(settled).toMatchObject({
          phase: "acknowledgement-required",
          workspace: saved.ref,
          accepted: { acceptedRecordId: second.accepted.acceptedRecordId },
          acknowledgement: prior,
          diagnostics: [{ kind: "stale-expected" }],
        });
      }
      expect(published.map((row) => row.phase)).toEqual(["assessing", "assessing", settled.phase]);
      await binding.detach();
    },
  );

  test("retries a retained installation after recovered restart without weakening ABA freshness", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-restart-installation-context"),
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    }) as unknown as ResolvedDerivationContextV1;
    const expected = await revision(7, "export const value = 1;\n");
    const target = await revision(2, "export const value = 2;\n", 2);
    const fixture = await acceptedInstallationFixture(
      expected,
      "export const value = 2;\n",
      context,
    );
    const after = snapshot(fixture.acceptedRecord, context);
    const priorHead = Object.freeze({
      ...fixture.acceptedRecord.head,
      seq: 0,
      projectId: id("npr2_b3:", "native-restart-installation-prior-project"),
    });

    const recoveredBinding = async (
      captured: SavedWorkspaceRevisionV2,
      captureKind: "captured" | "observation-gap",
      followingCaptures: readonly SavedWorkspaceRevisionV2[] = [target],
      failInitialRecovery = false,
      acknowledgedRevision: SavedWorkspaceRevisionV2 = expected,
      acknowledgedHead: AcceptedProjectRevisionV3["head"] = priorHead,
      startPhase: NativeWorkspaceBindingStatusV2["phase"] = "held",
    ) => {
      const current = { value: after };
      const blobs = new MemorySourceBlobStore();
      const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
      await acknowledged(acknowledgements, blobs, acknowledgedRevision, acknowledgedHead);
      const authoring = authoringHarness(current, after);
      const recovered = {
        outcome: Object.freeze({
          kind: "recovered" as const,
          facts: Object.freeze({
            kind: "native-reconciliation" as const,
            acceptedFacts: Object.freeze({
              projectFactSnapshotId: id("b3:", "restart-install-accepted-facts"),
              derivationContextId: context.id,
            }),
            acknowledgedContentFacts: Object.freeze({
              projectFactSnapshotId: id("b3:", "restart-install-acknowledged-facts"),
              derivationContextId: context.id,
            }),
          }),
        }),
        work: EMPTY_RECOVERY_WORK,
      };
      if (failInitialRecovery) {
        authoring.recoverNative
          .mockRejectedValueOnce(new TypeError("project authoring is not ready"))
          .mockResolvedValue(recovered);
      } else {
        authoring.recoverNative.mockResolvedValue(recovered);
      }
      authoring.assess.mockResolvedValue({
        kind: "held",
        stage: "settlement",
        diagnostics: Object.freeze([new TypeError("delivery remains pending")]),
        work: EMPTY_AUTHORING_WORK,
      });
      let captures = 0;
      const following = [...followingCaptures];
      const snapshotter: NativeWorkspaceSnapshotterV2 = {
        captureSavedRevision: vi.fn(async () => {
          captures += 1;
          return {
            outcome:
              captures === 1
                ? captureKind === "observation-gap"
                  ? Object.freeze({
                      kind: "observation-gap" as const,
                      reason: "cursor-lost" as const,
                      current: captured,
                    })
                  : Object.freeze({ kind: "captured" as const, revision: captured })
                : Object.freeze({
                    kind: "captured" as const,
                    revision: following.shift() ?? target,
                  }),
            work: CAPTURE_WORK,
          };
        }),
        verifyCurrent: vi.fn(currentVerification),
        close: vi.fn(async () => {}),
      };
      const binding = createNativeWorkspaceBindingV2({
        lease: lease(captured.ref.bindingIncarnation),
        snapshotter,
        authoring: authoring.authoring,
        recovery: authoring.recovery,
        acceptedSnapshot: async () => current.value,
        acknowledgements,
        contentBlobs: blobs,
      });
      expect((await binding.start()).phase).toBe(startPhase);
      return { binding, authoring, acknowledgements };
    };

    const restarted = await revision(1, "export const value = 1;\n", 2);
    expect(restarted.ref.contentId).toBe(expected.ref.contentId);
    const recovered = await recoveredBinding(restarted, "observation-gap");
    const installer = {
      install: vi.fn(async (_plan: Parameters<NativeWorkspaceContentInstallerV2["install"]>[0]) =>
        Object.freeze({
          kind: "installed" as const,
          receipts: Object.freeze([
            {
              canonicalPath: "src/value.ts",
              savedVersion: "installed-target",
            },
          ]),
        }),
      ),
    };
    const installed = await recovered.binding.installAccepted({
      material: fixture.installationMaterial,
      installer,
    });
    expect(installed).toMatchObject({
      verifiedSynchronization: true,
      status: {
        phase: "synchronized",
        workspace: target.ref,
        accepted: { acceptedRecordId: fixture.acceptedRecord.acceptedRecordId },
        acknowledgement: { workspace: target.ref, head: fixture.acceptedRecord.head },
      },
    });
    expect(installer.install).toHaveBeenCalledOnce();
    expect(installer.install.mock.calls[0]![0]).toMatchObject({
      deliveryIntent: fixture.intent,
      expectedWorkspaceRevision: restarted.ref,
    });

    const stableTarget = await revision(3, "export const value = 2;\n", 2);
    const stableRefresh = await recoveredBinding(restarted, "observation-gap", [
      await revision(2, "export const value = 1;\n", 2),
      stableTarget,
    ]);
    expect((await stableRefresh.binding.refresh()).workspace).toMatchObject({
      generation: 2,
      contentId: restarted.ref.contentId,
    });
    const stableInstaller = {
      install: vi.fn(async (_plan: Parameters<NativeWorkspaceContentInstallerV2["install"]>[0]) =>
        Object.freeze({
          kind: "installed" as const,
          receipts: Object.freeze([
            {
              canonicalPath: "src/value.ts",
              savedVersion: "installed-after-stable-refresh",
            },
          ]),
        }),
      ),
    };
    const installedAfterStableRefresh = await stableRefresh.binding.installAccepted({
      material: fixture.installationMaterial,
      installer: stableInstaller,
    });
    expect(installedAfterStableRefresh).toMatchObject({
      verifiedSynchronization: true,
      status: {
        phase: "synchronized",
        workspace: stableTarget.ref,
        acknowledgement: { workspace: stableTarget.ref },
      },
    });
    expect(stableInstaller.install).toHaveBeenCalledOnce();
    expect(stableInstaller.install.mock.calls[0]![0]).toMatchObject({
      expectedWorkspaceRevision: {
        generation: 2,
        contentId: restarted.ref.contentId,
      },
    });

    const lateRecovery = await recoveredBinding(restarted, "captured", [target], true);
    const lateRecoveryInstaller = {
      install: vi.fn(async () =>
        Object.freeze({
          kind: "installed" as const,
          receipts: Object.freeze([
            {
              canonicalPath: "src/value.ts",
              savedVersion: "installed-after-recovery-retry",
            },
          ]),
        }),
      ),
    };
    const installedAfterRecoveryRetry = await lateRecovery.binding.installAccepted({
      material: fixture.installationMaterial,
      installer: lateRecoveryInstaller,
    });
    expect(installedAfterRecoveryRetry).toMatchObject({
      verifiedSynchronization: true,
      status: { phase: "synchronized", workspace: target.ref },
    });
    expect(lateRecovery.authoring.recoverNative).toHaveBeenCalledTimes(2);
    expect(lateRecoveryInstaller.install).toHaveBeenCalledOnce();

    const priorAccepted = await revision(9, "export const value = 2;\n");
    const restartedAccepted = await revision(1, "export const value = 2;\n", 2);
    const acceptedRecovery = await recoveredBinding(
      restartedAccepted,
      "captured",
      [],
      true,
      priorAccepted,
      fixture.acceptedRecord.head,
    );
    const noWriteInstaller = { install: vi.fn() };
    const reacknowledged = await acceptedRecovery.binding.installAccepted({
      material: fixture.installationMaterial,
      installer: noWriteInstaller as never,
    });
    expect(reacknowledged).toMatchObject({
      verifiedSynchronization: true,
      status: {
        phase: "synchronized",
        workspace: restartedAccepted.ref,
        acknowledgement: {
          workspace: restartedAccepted.ref,
          head: fixture.acceptedRecord.head,
        },
      },
    });
    expect(acceptedRecovery.authoring.recoverNative).toHaveBeenCalledTimes(2);
    expect(noWriteInstaller.install).not.toHaveBeenCalled();

    const externallyChanged = await revision(1, "export const value = 3;\n", 2);
    const changed = await recoveredBinding(externallyChanged, "observation-gap");
    const changedInstaller = { install: vi.fn() };
    const refusedChanged = await changed.binding.installAccepted({
      material: fixture.installationMaterial,
      installer: changedInstaller as never,
    });
    expect(refusedChanged.status).toMatchObject({
      phase: "acknowledgement-required",
      workspace: externallyChanged.ref,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "KST_SOURCE_INSTALL_HELD",
          fault: "user",
          repair: {
            id: "apply-source-plan-manually",
            params: {
              component: "project-source-installation",
              path: "src/value.ts",
              reason: "new-plan-required",
            },
          },
        }),
      ]),
    });
    expect(changedInstaller.install).not.toHaveBeenCalled();

    const changedThenRestored = await recoveredBinding(restarted, "observation-gap", [
      await revision(2, "export const value = 3;\n", 2),
      await revision(3, "export const value = 1;\n", 2),
    ]);
    expect((await changedThenRestored.binding.refresh()).workspace?.contentId).not.toBe(
      expected.ref.contentId,
    );
    expect((await changedThenRestored.binding.refresh()).workspace?.contentId).toBe(
      expected.ref.contentId,
    );
    const restoredInstaller = { install: vi.fn() };
    const refusedRestored = await changedThenRestored.binding.installAccepted({
      material: fixture.installationMaterial,
      installer: restoredInstaller as never,
    });
    expect(refusedRestored.status.phase).toBe("acknowledgement-required");
    expect(restoredInstaller.install).not.toHaveBeenCalled();

    const identicalResave = await revision(8, "export const value = 1;\n");
    const resaveTarget = await revision(9, "export const value = 2;\n");
    // Same incarnation and acknowledged bytes carry no edit: start authors nothing and waits for
    // delivery, which installs over them (BUGS #1564).
    const sameIncarnation = await recoveredBinding(
      identicalResave,
      "captured",
      [resaveTarget],
      false,
      expected,
      priorHead,
      "attaching",
    );
    expect(sameIncarnation.authoring.assess).not.toHaveBeenCalled();
    const sameIncarnationInstaller = {
      install: vi.fn(async (_plan: Parameters<NativeWorkspaceContentInstallerV2["install"]>[0]) =>
        Object.freeze({
          kind: "installed" as const,
          receipts: Object.freeze([
            { canonicalPath: "src/value.ts", savedVersion: "installed-over-resave" },
          ]),
        }),
      ),
    };
    const installedOverResave = await sameIncarnation.binding.installAccepted({
      material: fixture.installationMaterial,
      installer: sameIncarnationInstaller,
    });
    expect(installedOverResave).toMatchObject({
      verifiedSynchronization: true,
      status: { phase: "synchronized", workspace: resaveTarget.ref },
    });
    expect(sameIncarnationInstaller.install.mock.calls[0]![0]).toMatchObject({
      expectedWorkspaceRevision: identicalResave.ref,
    });

    await Promise.all([
      recovered.binding.detach(),
      stableRefresh.binding.detach(),
      lateRecovery.binding.detach(),
      acceptedRecovery.binding.detach(),
      changed.binding.detach(),
      changedThenRestored.binding.detach(),
      sameIncarnation.binding.detach(),
    ]);
  });

  test("changed captured content cannot inherit the prior synchronized acknowledgement", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context"),
    }) as unknown as ResolvedDerivationContextV1;
    const before = snapshot(accepted(1, context.id), context);
    const after = snapshot(accepted(2, context.id), context);
    const current = { value: before };
    const oldAsset = Uint8Array.of(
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
      0x0d,
      0x49,
      0x48,
      0x44,
      0x52,
      1,
    );
    const newAsset = Uint8Array.of(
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
      0x0d,
      0x49,
      0x48,
      0x44,
      0x52,
      2,
    );
    const oldRevision = await revision(1, "export const value = 1;\n", 1, oldAsset);
    const resaved = await revision(2, "export const value = 2;\n", 1, newAsset);
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, oldRevision, before.accepted.head);
    const authoring = authoringHarness(current, after);
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter: capturedSnapshotter(resaved),
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });

    const status = await binding.start();

    expect(authoring.assess).toHaveBeenCalledOnce();
    expect(authoring.assess.mock.calls[0]![0]).toMatchObject({
      sourceObservation: { kind: "newer-saved-revision" },
      candidateKey: { workspace: resaved.ref, head: before.accepted.head },
      acknowledgedAssets: [{ contentId: oldRevision.assets[0]!.contentId }],
      workspaceRevision: { assets: [{ contentId: resaved.assets[0]!.contentId }] },
    });
    expect(authoring.commit).toHaveBeenCalledOnce();
    expect(status).toMatchObject({
      phase: "synchronized",
      workspace: resaved.ref,
      accepted: { acceptedRevisionId: after.accepted.acceptedRevisionId },
      acknowledgement: {
        workspace: resaved.ref,
        head: after.accepted.head,
        assets: [{ contentId: resaved.assets[0]!.contentId }],
      },
      work: {
        // Capture, exact pre-commit freshness verification, then acknowledgement verification.
        capture: [CAPTURE_WORK, CAPTURE_WORK, CAPTURE_WORK],
        acknowledgement: [
          {
            phase: "load-acknowledged-input",
            loadsCompleted: 1,
            sourceBlobReadsCompleted: 1,
            assetBlobReadsCompleted: 1,
          },
          {
            phase: "settle-acknowledgement",
            sourceBlobPutsCompleted: 1,
            assetBlobPutsCompleted: 1,
            advancesCompleted: 1,
          },
        ],
      },
    });
    expect(authoring.recoverNative).not.toHaveBeenCalled();
  });

  test("an unchanged row keeps its blob and the next edit reuses the acknowledged content", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-retained-content"),
    }) as unknown as ResolvedDerivationContextV1;
    const first = snapshot(accepted(1, context.id), context);
    const second = snapshot(accepted(2, context.id), context);
    const third = snapshot(accepted(3, context.id), context);
    const current = { value: first };
    const asset = Uint8Array.of(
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
      0x0d,
      0x49,
      0x48,
      0x44,
      0x52,
      1,
    );
    const revisions = [
      await revision(2, "export const value = 2;\n", 1, asset),
      await revision(3, "export const value = 3;\n", 1, asset),
    ];
    let captureIndex = 0;
    const blobs = new MemorySourceBlobStore();
    // A store verifies each blob once per instance; the loss below is found by the next one.
    const stateDir = mkdtempSync(join(tmpdir(), "karst-native-ack-"));
    let store = new FsProjectContentAcknowledgementStore(stateDir, blobs);
    const acknowledgements: ProjectContentAcknowledgementStore = {
      load: (attachmentId) => store.load(attachmentId),
      advance: (expected, next) => store.advance(expected, next),
    };
    await acknowledged(
      acknowledgements,
      blobs,
      await revision(1, "export const value = 1;\n", 1, asset),
      first.accepted.head,
    );
    const authoring = authoringHarness(current, second);
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter: {
        captureSavedRevision: vi.fn(async () => ({
          outcome: Object.freeze({ kind: "captured" as const, revision: revisions[captureIndex]! }),
          work: CAPTURE_WORK,
        })),
        verifyCurrent: vi.fn(currentVerification),
        close: vi.fn(async () => {}),
      },
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });

    expect(await binding.start()).toMatchObject({
      phase: "synchronized",
      work: {
        acknowledgement: [
          {
            phase: "load-acknowledged-input",
            sourceBlobReadsCompleted: 1,
            assetBlobReadsCompleted: 1,
          },
          {
            phase: "settle-acknowledgement",
            sourceBlobPutsCompleted: 1,
            assetBlobPutsCompleted: 0,
            advancesCompleted: 1,
          },
        ],
      },
    });

    // Every blob is lost and the store is the next process's: the next edit reads the content it
    // acknowledged from memory, and the advance that finds the reused asset blob missing
    // publishes every blob again.
    (blobs as unknown as { blobs: Map<string, Uint8Array> }).blobs.clear();
    store = new FsProjectContentAcknowledgementStore(stateDir, blobs);
    captureIndex = 1;
    authoring.commit.mockImplementation(async () => {
      current.value = third;
      return {
        kind: "accepted" as const,
        accepted: third.accepted,
        annotationAtAcceptance: annotationAtAcceptance(third.accepted),
        work: EMPTY_AUTHORING_WORK,
      };
    });
    const status = await binding.refresh();
    const request = authoring.assess.mock.calls[1]![0];
    expect(new TextDecoder().decode(request.acknowledgedSources[0]!.bytes)).toBe(
      "export const value = 2;\n",
    );
    expect(request.acknowledgedAssets[0]!.contentId).toBe(revisions[0]!.assets[0]!.contentId);
    expect(status).toMatchObject({
      phase: "synchronized",
      acknowledgement: { workspace: revisions[1]!.ref, head: third.accepted.head },
      work: {
        acknowledgement: [
          { phase: "load-acknowledged-input", sourceBlobReadsStarted: 0, assetBlobReadsStarted: 0 },
          {
            phase: "settle-acknowledgement",
            sourceBlobPutsCompleted: 2,
            assetBlobPutsCompleted: 1,
            advancesCompleted: 2,
          },
        ],
      },
    });
    expect(await blobs.read(status.acknowledgement!.assets[0]!.blobRef)).toEqual(asset);
    rmSync(stateDir, { recursive: true, force: true });
  });

  test("reports admission reasons on an accepted native save without holding it", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-admission-reasons"),
    }) as unknown as ResolvedDerivationContextV1;
    const before = snapshot(accepted(1, context.id), context);
    const after = snapshot(accepted(2, context.id), context);
    const current = { value: before };
    const oldRevision = await revision(1, "export const value = 1;\n");
    const resaved = await revision(2, "export const value = 2;\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, oldRevision, before.accepted.head);
    // What the shared policy mints when `admission.confirmations` is false.
    const reported = admissionReasonsDiagnosticV1(["visibility-widening"]);
    const unrelated = Object.freeze({
      code: "KST_AUTHORING_COORDINATION_FAILED",
      fault: "user" as const,
      repairId: "report-system-fault",
      params: Object.freeze([Object.freeze({ key: "reason", value: "unrelated" })]),
    });
    const authoring = authoringHarness(current, after, [reported, unrelated]);
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter: capturedSnapshotter(resaved),
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });

    const status = await binding.start();

    expect(authoring.commit).toHaveBeenCalledOnce();
    // The save lands: non-blocking means the phase stays synchronized and no
    // confirmation is required, while the reasons are still reported.
    expect(status.phase).toBe("synchronized");
    expect(status.confirmation).toBeNull();
    expect(status.accepted).toMatchObject({
      acceptedRevisionId: after.accepted.acceptedRevisionId,
    });
    // Only the admission report travels; other assessment rows stay private.
    expect(status.diagnostics).toEqual([reported]);
    expect(binding.status().diagnostics).toEqual([reported]);
  });

  test("reports a gate refusal of a native save by the gate's coded rows", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-gate-refusal"),
    }) as unknown as ResolvedDerivationContextV1;
    const before = snapshot(accepted(1, context.id), context);
    const current = { value: before };
    const oldRevision = await revision(1, "export const value = 1;\n");
    const resaved = await revision(2, "export const value = 2;\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, oldRevision, before.accepted.head);
    // A route conflict the admission policy refuses.
    const refusal = Object.freeze({
      code: "KST_ROUTE_PATH_CONFLICT",
      fault: "user" as const,
      repairId: "route-pattern-conflict",
      params: Object.freeze([Object.freeze({ key: "pattern", value: "/api/stream" })]),
    });
    const authoring = authoringHarness(current, before);
    authoring.assess.mockImplementation(
      async () =>
        ({
          kind: "refused" as const,
          assessment: {
            kind: "refused",
            assessment: { diagnostics: [refusal], outcome: "refuse" },
            work: {},
          },
          work: EMPTY_AUTHORING_WORK,
        }) as unknown as ProjectAuthoringAssessmentAttemptV2,
    );
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter: capturedSnapshotter(resaved),
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });

    const status = await binding.start();

    expect(authoring.commit).not.toHaveBeenCalled();
    expect(status.phase).toBe("refused");
    expect(status.diagnostics).toEqual([refusal]);
  });

  // The trailing hint after a `change` (native-chokidar-workspace-binding.ts) refreshes
  // changed-only. Content `value = 2` is refused; any other is accepted.
  async function changedOnlyFixture(name: string) {
    const context = Object.freeze({
      id: id("dc1_b3:", name),
    }) as unknown as ResolvedDerivationContextV1;
    const before = snapshot(accepted(1, context.id), context);
    const current = { value: before };
    const synced = await revision(1, "export const value = 1;\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, synced, before.accepted.head);
    const refusal = Object.freeze({ code: "KST_ROUTE_PATH_CONFLICT", fault: "user" as const });
    const refusedText = "export const value = 2;\n";
    const refusedContent = (await revision(1, refusedText)).ref.contentId;
    const authoring = authoringHarness(current, snapshot(accepted(2, context.id), context));
    const ready = authoring.assess.getMockImplementation()!;
    authoring.assess.mockImplementation(async (request, signal) =>
      request.workspaceRevision.ref.contentId === refusedContent
        ? ({
            kind: "refused",
            assessment: { kind: "refused", assessment: { diagnostics: [refusal] }, work: {} },
            work: EMPTY_AUTHORING_WORK,
          } as unknown as ProjectAuthoringAssessmentAttemptV2)
        : ready(request, signal),
    );
    const folder = { saved: synced, captureGate: null as Promise<void> | null };
    const captureEntered = { signal: deferred() };
    const snapshotter: NativeWorkspaceSnapshotterV2 = {
      captureSavedRevision: vi.fn(async () => {
        const read = folder.saved;
        const gate = folder.captureGate;
        if (gate !== null) {
          folder.captureGate = null;
          captureEntered.signal.resolve();
          await gate;
        }
        return {
          outcome: Object.freeze({ kind: "captured" as const, revision: read }),
          work: CAPTURE_WORK,
        };
      }),
      // A verification compares content; the portable snapshotter compares stat fingerprints too.
      verifyCurrent: vi.fn(async (expected: SavedWorkspaceRevisionV2) => ({
        outcome: Object.freeze({
          kind:
            expected.ref.contentId === folder.saved.ref.contentId
              ? ("current" as const)
              : ("changed" as const),
        }),
        work: CAPTURE_WORK,
      })),
      close: vi.fn(async () => {}),
    };
    const open = () =>
      createNativeWorkspaceBindingV2({
        lease: lease(),
        snapshotter,
        authoring: authoring.authoring,
        recovery: authoring.recovery,
        acceptedSnapshot: async () => current.value,
        acknowledgements,
        contentBlobs: blobs,
      });
    const verdict = (status: NativeWorkspaceBindingStatusV2) => ({
      phase: status.phase,
      diagnostics: status.diagnostics,
    });
    const binding = open();
    expect(await binding.start()).toMatchObject({ phase: "synchronized" });
    let generation = 1;
    return {
      binding,
      authoring,
      acknowledgements,
      snapshotter,
      refusal,
      verdict,
      /** The next save of `text` in the folder, at the next generation. */
      save: async (text: string) => {
        generation += 1;
        folder.saved = await revision(generation, text);
        return folder.saved;
      },
      /** The next capture waits until the returned release is called. */
      holdNextCapture: () => {
        const release = deferred();
        captureEntered.signal = deferred();
        folder.captureGate = release.promise;
        return { entered: captureEntered.signal.promise, release: () => release.resolve() };
      },
      refused: async () => {
        const status = await binding.refresh();
        expect(status).toMatchObject({ phase: "refused", diagnostics: [refusal] });
        return status;
      },
      // Cold: a fresh opening of the same folder, nothing reused.
      cold: async () => {
        const fresh = open();
        const status = await fresh.start();
        await fresh.detach();
        return verdict(status);
      },
      refusedText,
    };
  }

  test("a changed-only refresh skips a settled capture's unchanged folder and equals a cold opening", async () => {
    const f = await changedOnlyFixture("native-changed-only");
    const { binding, authoring } = f;

    // The acknowledged capture, unchanged: nothing is reconciled, the binding stays synchronized.
    const synchronized = binding.status();
    expect(await binding.refresh(undefined, true)).toBe(synchronized);
    expect(await f.cold()).toEqual(f.verdict(synchronized));

    // A refused save, then the same folder: no capture or assessment, the same refusal.
    await f.save(f.refusedText);
    const refused = await f.refused();
    expect(authoring.assess).toHaveBeenCalledOnce();
    const captures = vi.mocked(f.snapshotter.captureSavedRevision).mock.calls.length;
    expect(await binding.refresh(undefined, true)).toBe(refused);
    expect(binding.status()).toBe(refused);
    expect(f.snapshotter.captureSavedRevision).toHaveBeenCalledTimes(captures);
    expect(authoring.assess).toHaveBeenCalledOnce();
    expect(await f.cold()).toEqual(f.verdict(refused));
    expect(authoring.assess).toHaveBeenCalledTimes(2);

    // A write the watcher dropped: new content is reconciled and accepted.
    const dropped = await f.save("export const value = 3;\n");
    expect(await binding.refresh(undefined, true)).toMatchObject({
      phase: "synchronized",
      workspace: dropped.ref,
    });
    expect(authoring.assess).toHaveBeenCalledTimes(3);
    expect(authoring.commit).toHaveBeenCalledOnce();
    await binding.detach();
  });

  test("a changed-only refresh reconciles a capture its status holds no verdict on", async () => {
    const f = await changedOnlyFixture("native-changed-only-held");
    const { binding, authoring } = f;
    // The acknowledgement load fails: the run ends `held` on its capture.
    await f.save("export const value = 3;\n");
    vi.spyOn(f.acknowledgements, "load").mockRejectedValueOnce(new Error("store unavailable"));
    expect(await binding.refresh()).toMatchObject({ phase: "held" });
    expect(authoring.assess).not.toHaveBeenCalled();
    // The same folder: the changed-only refresh reconciles it.
    expect(await binding.refresh(undefined, true)).toMatchObject({ phase: "synchronized" });
    expect(authoring.assess).toHaveBeenCalledOnce();
    await binding.detach();
  });

  test("a changed-only refresh is full once a full request joins it, and its follow-up only when every join was changed-only", async () => {
    const f = await changedOnlyFixture("native-changed-only-joins");
    const { binding, authoring } = f;
    await f.save(f.refusedText);
    await f.refused();
    expect(authoring.assess).toHaveBeenCalledOnce();

    // A full request joins a changed-only run that has not begun: the run is full.
    const run = binding.refresh(undefined, true);
    expect(binding.refresh()).toBe(run);
    await run;
    expect(authoring.assess).toHaveBeenCalledTimes(2);

    // Changed-only joins of a begun run: the follow-up is changed-only, verifies and reconciles nothing.
    const verifies = () => vi.mocked(f.snapshotter.verifyCurrent).mock.calls.length;
    let hold = f.holdNextCapture();
    let running = binding.refresh();
    await hold.entered;
    const verified = verifies();
    expect(binding.refresh(undefined, true)).toBe(running);
    hold.release();
    await running;
    await vi.waitFor(() => expect(verifies()).toBe(verified + 1));
    expect(authoring.assess).toHaveBeenCalledTimes(3);

    // A full join among them: the follow-up is full and assesses the folder again.
    hold = f.holdNextCapture();
    running = binding.refresh();
    await hold.entered;
    void binding.refresh();
    void binding.refresh(undefined, true);
    hold.release();
    await running;
    await vi.waitFor(() => expect(authoring.assess).toHaveBeenCalledTimes(5));
    expect(verifies()).toBe(verified + 1);
    await binding.detach();
  });

  test("vendors the URL imports a native save was refused for and assesses the folder again", async () => {
    // A human edit's new URL import is vendored as a dependency change.
    const context = Object.freeze({
      id: id("dc1_b3:", "native-url-vendoring"),
    }) as unknown as ResolvedDerivationContextV1;
    const before = snapshot(accepted(1, context.id), context);
    const current = { value: before };
    const oldRevision = await revision(1, "export const value = 1;\n");
    const resaved = await revision(2, 'export { value } from "https://mods.test/a.js";\n');
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, oldRevision, before.accepted.head);
    const url = "https://mods.test/a.js";
    const notVendored = Object.freeze({
      code: "KST_URL_IMPORT_NOT_VENDORED",
      fault: "user" as const,
      message: "not vendored",
      repair: Object.freeze({
        id: "vendor-url-import",
        params: Object.freeze({ url, urls: Object.freeze([url]) }),
      }),
    });
    const later = Object.freeze({
      code: "KST_ROUTE_PATH_CONFLICT",
      fault: "user" as const,
      message: "a later refusal",
    });
    const vendored = Object.freeze({
      code: "KST_URL_IMPORTS_NOW_VENDORED",
      fault: "user" as const,
      message: "vendored",
      repair: Object.freeze({
        id: "resubmit-vendored-change",
        params: Object.freeze({ urls: [url] }),
      }),
    });
    const authoring = authoringHarness(current, before);
    const refusedWith = (row: unknown) =>
      ({
        kind: "refused" as const,
        assessment: {
          kind: "refused",
          assessment: { diagnostics: [row], outcome: "refuse" },
          work: {},
        },
        work: EMPTY_AUTHORING_WORK,
      }) as unknown as ProjectAuthoringAssessmentAttemptV2;
    const assessing = deferred();
    const release = deferred();
    authoring.assess
      .mockImplementationOnce(async () => {
        assessing.resolve();
        await release.promise;
        return refusedWith(notVendored);
      })
      .mockResolvedValue(refusedWith(later));
    const vendorUrlImports = vi.fn(async () => ({
      kind: "vendored" as const,
      diagnostics: [vendored],
    }));
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter: capturedSnapshotter(resaved),
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
      vendorUrlImports,
    });

    const starting = binding.start();
    await assessing.promise;
    // A changed-only join (a trailing hint) still leaves vendoring's follow-up full.
    expect(binding.refresh(undefined, true)).toBe(starting);
    release.resolve();
    const status = await starting;

    expect(vendorUrlImports).toHaveBeenCalledExactlyOnceWith([url]);
    expect(status.phase).toBe("refused");
    expect(status.diagnostics).toEqual([vendored]);
    await vi.waitFor(() => expect(binding.status().diagnostics).toEqual([later]));
    expect(authoring.assess).toHaveBeenCalledTimes(2);
    expect(vendorUrlImports).toHaveBeenCalledOnce();
  });

  test("reports admission reasons on an accepted native save that still requires installation", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-admission-reasons-install"),
    }) as unknown as ResolvedDerivationContextV1;
    const before = snapshot(accepted(1, context.id), context);
    const after = snapshot(accepted(2, context.id), context);
    const current = { value: before };
    const oldRevision = await revision(1, "export const value = 1;\n");
    const resaved = await revision(2, "export const value = 2;\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, oldRevision, before.accepted.head);
    const reported = admissionReasonsDiagnosticV1(["visibility-widening"]);
    const authoring = authoringHarness(current, after, [reported]);
    // Normalized accepted bytes differ from what was captured, so the commit
    // settles `acknowledgement-required` instead of `synchronized`. The change
    // is in accepted history either way, so the reasons must still be reported.
    authoring.assess.mockImplementation(async (request) => ({
      kind: "ready" as const,
      candidate: authoring.candidateFor(request as NativeAuthoringRequestV2, "install-required"),
      work: EMPTY_AUTHORING_WORK,
    }));
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter: capturedSnapshotter(resaved),
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });

    const status = await binding.start();

    expect(authoring.commit).toHaveBeenCalledOnce();
    expect(status.phase).toBe("acknowledgement-required");
    expect(status.confirmation).toBeNull();
    expect(status.accepted).toMatchObject({
      acceptedRevisionId: after.accepted.acceptedRevisionId,
    });
    expect(status.diagnostics).toContainEqual(reported);
  });

  describe("assessed candidate lifecycle", () => {
    const readyFixture = async (seed: string) => {
      const context = Object.freeze({
        id: id("dc1_b3:", `native-candidate-lifecycle-${seed}`),
      }) as unknown as ResolvedDerivationContextV1;
      const before = snapshot(accepted(1, context.id), context);
      const after = snapshot(accepted(2, context.id), context);
      const current = { value: before };
      const oldRevision = await revision(1, "export const value = 1;\n");
      const changed = await revision(2, "export const value = 2;\n");
      const blobs = new MemorySourceBlobStore();
      const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
      await acknowledged(acknowledgements, blobs, oldRevision, before.accepted.head);
      const authoring = authoringHarness(current, after);
      let candidate: ProjectAuthoringCandidateV2 | undefined;
      authoring.assess.mockImplementationOnce(async (request) => {
        const assessedCandidate = authoring.candidateFor(request as NativeAuthoringRequestV2);
        candidate = assessedCandidate;
        return { kind: "ready", candidate: assessedCandidate, work: EMPTY_AUTHORING_WORK };
      });
      const snapshotter = capturedSnapshotter(changed);
      const binding = createNativeWorkspaceBindingV2({
        lease: lease(),
        snapshotter,
        authoring: authoring.authoring,
        recovery: authoring.recovery,
        acceptedSnapshot: async () => current.value,
        acknowledgements,
        contentBlobs: blobs,
      });
      return {
        authoring,
        binding,
        candidate: () => candidate!,
        changed,
        snapshotter,
        context,
        before,
      };
    };

    test.each(["running", "paused"] as const)(
      "a save before commit releases the candidate once and is reconciled as a newer save while %s",
      async (mode) => {
        // A save that lands during the freshness check before commit is no fault: the stale
        // candidate is released and the newer save is reconciled, not reported.
        const fixture = await readyFixture(`ready-newer-save-${mode}`);
        const newer = await revision(3, "export const value = 3;\n");
        let folder = fixture.changed;
        vi.mocked(fixture.snapshotter.captureSavedRevision).mockImplementation(async () => ({
          outcome: Object.freeze({ kind: "captured" as const, revision: folder }),
          work: CAPTURE_WORK,
        }));
        vi.mocked(fixture.snapshotter.verifyCurrent).mockImplementationOnce(async () => {
          folder = newer;
          if (mode === "paused") fixture.binding.pause();
          return { outcome: Object.freeze({ kind: "changed" as const }), work: CAPTURE_WORK };
        });
        projectAuthoringLifecycle.abandon.mockResolvedValueOnce(
          Object.freeze({
            kind: "released" as const,
            work: EMPTY_AUTHORING_WORK,
          }),
        );
        const published: NativeWorkspaceBindingStatusV2[] = [];
        fixture.binding.subscribe((status) => published.push(status));

        let status = await fixture.binding.start();
        if (mode === "paused") {
          expect(status).toMatchObject({
            phase: "paused",
            workspace: fixture.changed.ref,
            diagnostics: [],
          });
          expect(fixture.authoring.assess).toHaveBeenCalledOnce();
          status = await fixture.binding.resume();
        }

        // Every uncoded diagnostic is reported as KST_PROJECT_HOST_OPERATION_FAILED `report-system-fault`; none is published.
        expect(published.flatMap((row) => row.diagnostics)).toEqual([]);
        expect(published.map((row) => row.phase)).not.toContain("stale");
        expect(projectAuthoringLifecycle.abandon).toHaveBeenCalledOnce();
        expect(projectAuthoringLifecycle.abandon).toHaveBeenCalledWith(
          fixture.authoring.authoring,
          fixture.candidate(),
        );
        expect(fixture.authoring.assess).toHaveBeenCalledTimes(2);
        expect(fixture.authoring.assess.mock.calls[1]![0]).toMatchObject({
          workspaceRevision: { ref: newer.ref },
        });
        expect(fixture.authoring.commit).toHaveBeenCalledOnce();
        expect(status).toMatchObject({
          phase: "synchronized",
          workspace: newer.ref,
          diagnostics: [],
        });
        await fixture.binding.detach();
      },
    );

    test("a pause during the recapture after a save before commit authors nothing", async () => {
      const fixture = await readyFixture("ready-newer-save-pause-during-recapture");
      const newer = await revision(3, "export const value = 3;\n");
      let folder = fixture.changed;
      vi.mocked(fixture.snapshotter.captureSavedRevision).mockImplementation(async () => {
        // The pause lands while the recapture reads the folder, after the recapture decision.
        if (folder === newer) fixture.binding.pause();
        return {
          outcome: Object.freeze({ kind: "captured" as const, revision: folder }),
          work: CAPTURE_WORK,
        };
      });
      vi.mocked(fixture.snapshotter.verifyCurrent).mockImplementationOnce(async () => {
        folder = newer;
        return { outcome: Object.freeze({ kind: "changed" as const }), work: CAPTURE_WORK };
      });
      projectAuthoringLifecycle.abandon.mockResolvedValueOnce(
        Object.freeze({ kind: "released" as const, work: EMPTY_AUTHORING_WORK }),
      );

      const paused = await fixture.binding.start();

      expect(paused).toMatchObject({ phase: "paused", diagnostics: [] });
      expect(fixture.authoring.assess).toHaveBeenCalledOnce();
      expect(fixture.authoring.commit).not.toHaveBeenCalled();
      vi.mocked(fixture.snapshotter.captureSavedRevision).mockImplementation(async () => ({
        outcome: Object.freeze({ kind: "captured" as const, revision: folder }),
        work: CAPTURE_WORK,
      }));
      expect(await fixture.binding.resume()).toMatchObject({
        phase: "synchronized",
        workspace: newer.ref,
        diagnostics: [],
      });
      expect(fixture.authoring.commit).toHaveBeenCalledOnce();
      await fixture.binding.detach();
    });

    test("surfaces held ready-candidate cleanup instead of reporting stale", async () => {
      const fixture = await readyFixture("ready-cleanup-held");
      vi.mocked(fixture.snapshotter.verifyCurrent).mockResolvedValueOnce({
        outcome: Object.freeze({ kind: "changed" as const }),
        work: CAPTURE_WORK,
      });
      const cleanupDiagnostic = Object.freeze({ code: "ready-candidate-cleanup-held" });
      projectAuthoringLifecycle.abandon.mockResolvedValueOnce(
        Object.freeze({
          kind: "held" as const,
          diagnostics: Object.freeze([cleanupDiagnostic]),
          work: EMPTY_AUTHORING_WORK,
        }),
      );

      const status = await fixture.binding.start();

      expect(status.phase).toBe("held");
      expect(status.diagnostics).toEqual([{ kind: "changed" }, cleanupDiagnostic]);
      expect(status.work.authoring).toEqual([EMPTY_AUTHORING_WORK, EMPTY_AUTHORING_WORK]);
      expect(projectAuthoringLifecycle.abandon).toHaveBeenCalledOnce();
    });

    test("releases a ready candidate when freshness verification throws", async () => {
      const fixture = await readyFixture("ready-verification-throw");
      const verificationFailure = new TypeError("freshness verification failed");
      vi.mocked(fixture.snapshotter.verifyCurrent).mockRejectedValueOnce(verificationFailure);
      projectAuthoringLifecycle.abandon.mockResolvedValueOnce(
        Object.freeze({
          kind: "released" as const,
          work: EMPTY_AUTHORING_WORK,
        }),
      );

      const status = await fixture.binding.start();

      expect(status).toMatchObject({
        phase: "held",
        diagnostics: [verificationFailure],
        work: { authoring: [EMPTY_AUTHORING_WORK, EMPTY_AUTHORING_WORK] },
      });
      expect(fixture.authoring.commit).not.toHaveBeenCalled();
      expect(projectAuthoringLifecycle.abandon).toHaveBeenCalledOnce();
      expect(projectAuthoringLifecycle.abandon).toHaveBeenCalledWith(
        fixture.authoring.authoring,
        fixture.candidate(),
      );
    });
  });

  test("does not acknowledge captured bytes when the admitted merge requires installation", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-install"),
    }) as unknown as ResolvedDerivationContextV1;
    const before = snapshot(accepted(1, context.id), context);
    const after = snapshot(accepted(2, context.id), context);
    const current = { value: before };
    const oldRevision = await revision(1, "export const h1 = 1;\n");
    const humanRevision = await revision(2, "export const h1 = 2;\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    const prior = await acknowledged(acknowledgements, blobs, oldRevision, before.accepted.head);
    const authoring = authoringHarness(current, after);
    const postWalDiagnostic = Object.freeze({ code: "post-wal-install-publication-held" });
    authoring.assess.mockImplementationOnce(async (request) => ({
      kind: "ready",
      candidate: authoring.candidateFor(request as NativeAuthoringRequestV2, "install-required"),
      work: EMPTY_AUTHORING_WORK,
    }));
    authoring.commit.mockImplementationOnce(async () => {
      current.value = after;
      return Object.freeze({
        kind: "held-after-commit",
        accepted: Object.freeze({
          kind: "accepted",
          accepted: after.accepted,
          work: Object.freeze({}),
        }),
        diagnostics: Object.freeze([postWalDiagnostic]),
        stage: "settlement",
        work: EMPTY_AUTHORING_WORK,
      }) as unknown as ProjectAuthoringCommitAttemptV2;
    });
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter: capturedSnapshotter(humanRevision),
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });

    const status = await binding.start();

    expect(status).toMatchObject({
      phase: "acknowledgement-required",
      workspace: humanRevision.ref,
      accepted: { acceptedRevisionId: after.accepted.acceptedRevisionId },
      acknowledgement: prior,
    });
    expect(status.diagnostics).toEqual([
      {
        kind: "native-install-required",
        expectedWorkspaceRevision: humanRevision.ref,
      },
      postWalDiagnostic,
    ]);
    expect(status.work.acknowledgement).toHaveLength(1);
    expect(authoring.commit).toHaveBeenCalledOnce();
    await expect(acknowledgements.load(prior.attachmentId)).resolves.toEqual(prior);
  });

  test("names the rewritten paths on the install-required row", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-rewritten"),
    }) as unknown as ResolvedDerivationContextV1;
    const before = snapshot(accepted(1, context.id), context);
    const after = snapshot(accepted(2, context.id), context);
    const current = { value: before };
    const oldRevision = await revision(1, "export const h1 = 1;\n");
    const humanRevision = await revision(2, "export const h1 = 2;\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, oldRevision, before.accepted.head);
    const authoring = authoringHarness(current, after);
    authoring.assess.mockImplementationOnce(async (request) => ({
      kind: "ready",
      candidate: Object.freeze({
        ...authoring.candidateFor(request as NativeAuthoringRequestV2, "install-required"),
        rewrittenPaths: Object.freeze(["app/h1.ts"]),
      }),
      work: EMPTY_AUTHORING_WORK,
    }));
    authoring.commit.mockImplementationOnce(async () => {
      current.value = after;
      return Object.freeze({
        kind: "accepted",
        accepted: after.accepted,
        work: EMPTY_AUTHORING_WORK,
      }) as unknown as ProjectAuthoringCommitAttemptV2;
    });
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter: capturedSnapshotter(humanRevision),
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });

    const status = await binding.start();

    expect(status.phase).toBe("acknowledgement-required");
    expect(status.diagnostics[0]).toEqual({
      kind: "native-install-required",
      expectedWorkspaceRevision: humanRevision.ref,
      rewrittenPaths: ["app/h1.ts"],
    });
  });

  test("retains a committed result across acknowledgement failure and retries only settlement", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-retry"),
    }) as unknown as ResolvedDerivationContextV1;
    const before = snapshot(accepted(1, context.id), context);
    const after = snapshot(accepted(2, context.id), context);
    const current = { value: before };
    const oldRevision = await revision(1, "export const value = 1;\n");
    const changed = await revision(2, "export const value = 2;\n");
    const recaptured = await revision(3, "export const value = 2;\n");
    const blobs = new MemorySourceBlobStore();
    const durable = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(durable, blobs, oldRevision, before.accepted.head);
    let rejectAdvance = true;
    const acknowledgements: ProjectContentAcknowledgementStore = {
      load: (attachmentId) => durable.load(attachmentId),
      async advance(expected, next) {
        if (rejectAdvance) {
          rejectAdvance = false;
          throw new Error("acknowledgement cut");
        }
        return durable.advance(expected, next);
      },
    };
    const authoring = authoringHarness(current, after);
    const captures = [changed, recaptured];
    const snapshotter: NativeWorkspaceSnapshotterV2 = {
      captureSavedRevision: vi.fn(async () => ({
        outcome: Object.freeze({ kind: "captured" as const, revision: captures.shift()! }),
        work: CAPTURE_WORK,
      })),
      verifyCurrent: vi.fn(currentVerification),
      close: vi.fn(async () => {}),
    };
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter,
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });

    const failed = await binding.start();
    const retried = await binding.refresh();

    expect(failed.phase).toBe("held");
    expect(failed.accepted).toMatchObject({
      acceptedRevisionId: after.accepted.acceptedRevisionId,
      acceptedRecordId: after.accepted.acceptedRecordId,
      head: after.accepted.head,
    });
    expect(failed.work.acknowledgement.at(-1)).toMatchObject({
      phase: "settle-acknowledgement",
      advancesStarted: 1,
      advancesCompleted: 0,
    });
    expect(retried.phase).toBe("synchronized");
    expect(authoring.assess).toHaveBeenCalledOnce();
    expect(authoring.commit).toHaveBeenCalledOnce();
    expect(await durable.load(changed.ref.attachmentId)).toMatchObject({
      workspace: recaptured.ref,
      head: after.accepted.head,
    });
  });

  test("restart accepts synchronization only from exact durable workspace and head", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-restart"),
    }) as unknown as ResolvedDerivationContextV1;
    const acceptedSnapshot = snapshot(accepted(3, context.id), context);
    const captured = await revision(3, "export const value = 3;\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, captured, acceptedSnapshot.accepted.head);
    const authoring = authoringHarness({ value: acceptedSnapshot }, acceptedSnapshot);
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter: capturedSnapshotter(captured),
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => acceptedSnapshot,
      acknowledgements,
      contentBlobs: blobs,
    });

    await expect(binding.start()).resolves.toMatchObject({ phase: "synchronized" });
    expect(authoring.assess).not.toHaveBeenCalled();
    expect(authoring.commit).not.toHaveBeenCalled();
  });

  test("an acknowledgement from a later binding incarnation than the lease holds with a coded system fault", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-future-incarnation"),
    }) as unknown as ResolvedDerivationContextV1;
    const acceptedSnapshot = snapshot(accepted(3, context.id), context);
    const acknowledgedRevision = await revision(1, "export const value = 3;\n", 3);
    const captured = await revision(4, "export const value = 4;\n", 2);
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(
      acknowledgements,
      blobs,
      acknowledgedRevision,
      acceptedSnapshot.accepted.head,
    );
    const authoring = authoringHarness({ value: acceptedSnapshot }, acceptedSnapshot);
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(2),
      snapshotter: capturedSnapshotter(captured),
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => acceptedSnapshot,
      acknowledgements,
      contentBlobs: blobs,
    });

    const status = await binding.start();

    expect(status.phase).toBe("held");
    expect(status.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_ACCEPTED_ARTIFACT_CORRESPONDENCE_FAILED",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: { component: "durable-acknowledgement", reason: "future-binding-incarnation" },
        },
      }),
    ]);
    expect(status.work.acknowledgement).toMatchObject([{ sourceBlobReadsStarted: 0 }]);
    expect(authoring.recoverNative).not.toHaveBeenCalled();
    expect(authoring.assess).not.toHaveBeenCalled();
    expect(authoring.commit).not.toHaveBeenCalled();
  });

  test("an acknowledgement from a later binding incarnation than the lease holds installation before any write", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-future-incarnation-installation"),
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    }) as unknown as ResolvedDerivationContextV1;
    const captured = await revision(1, "export const value = 1;\n", 2);
    const fixture = await acceptedInstallationFixture(
      captured,
      "export const value = 2;\n",
      context,
    );
    const current = snapshot(fixture.acceptedRecord, context);
    const priorHead = Object.freeze({
      ...fixture.acceptedRecord.head,
      seq: 0,
      projectId: id("npr2_b3:", "native-future-incarnation-prior-project"),
    });
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(
      acknowledgements,
      blobs,
      await revision(1, "export const value = 1;\n", 3),
      priorHead,
    );
    const authoring = authoringHarness({ value: current }, current);
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(2),
      snapshotter: capturedSnapshotter(captured),
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current,
      acknowledgements,
      contentBlobs: blobs,
    });
    expect((await binding.start()).phase).toBe("held");

    const installer = { install: vi.fn() };
    const attempt = await binding.installAccepted({
      material: fixture.installationMaterial,
      installer: installer as never,
    });

    expect(attempt).toMatchObject({
      installation: null,
      status: {
        phase: "held",
        diagnostics: [
          {
            code: "KST_ACCEPTED_ARTIFACT_CORRESPONDENCE_FAILED",
            fault: "system",
            repair: {
              id: "report-system-fault",
              params: {
                component: "durable-acknowledgement",
                reason: "future-binding-incarnation",
              },
            },
          },
        ],
      },
    });
    expect(installer.install).not.toHaveBeenCalled();
    await binding.detach();
  });

  test.each(["running", "paused"] as const)(
    "a save during acknowledged refresh verification is a newer save, not a fault, while %s",
    async (mode) => {
      // #1149: a save at restart serving lands while the refresh verifies the exact acknowledged
      // capture. The folder moved past its acknowledgement; that is an ordinary newer save. A
      // binding paused meanwhile never authors; resuming reconciles the save.
      const context = Object.freeze({
        id: id("dc1_b3:", "native-context-verify-ack"),
      }) as unknown as ResolvedDerivationContextV1;
      const acceptedSnapshot = snapshot(accepted(3, context.id), context);
      const next = snapshot(accepted(4, context.id), context);
      const current = { value: acceptedSnapshot };
      const captured = await revision(3, "export const value = 3;\n");
      const saved = await revision(4, "export const value = 4;\n");
      const blobs = new MemorySourceBlobStore();
      const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
      await acknowledged(acknowledgements, blobs, captured, acceptedSnapshot.accepted.head);
      const authoring = authoringHarness(current, next);
      let folder = captured;
      const snapshotter = capturedSnapshotter(captured);
      vi.mocked(snapshotter.captureSavedRevision).mockImplementation(async () => ({
        outcome: Object.freeze({ kind: "captured" as const, revision: folder }),
        work: CAPTURE_WORK,
      }));
      let pause = () => {};
      vi.mocked(snapshotter.verifyCurrent).mockImplementationOnce(async () => {
        folder = saved;
        if (mode === "paused") pause();
        return { outcome: Object.freeze({ kind: "changed" as const }), work: CAPTURE_WORK };
      });
      const binding = createNativeWorkspaceBindingV2({
        lease: lease(),
        snapshotter,
        authoring: authoring.authoring,
        recovery: authoring.recovery,
        acceptedSnapshot: async () => current.value,
        acknowledgements,
        contentBlobs: blobs,
      });
      pause = () => void binding.pause();
      const published: NativeWorkspaceBindingStatusV2[] = [];
      binding.subscribe((status) => published.push(status));

      let status = await binding.start();
      if (mode === "paused") {
        expect(status).toMatchObject({ phase: "paused", workspace: captured.ref, diagnostics: [] });
        expect(authoring.assess).not.toHaveBeenCalled();
        status = await binding.resume();
      }

      // Every uncoded diagnostic is reported as KST_PROJECT_HOST_OPERATION_FAILED `report-system-fault`; none is published.
      expect(published.flatMap((row) => row.diagnostics)).toEqual([]);
      // The second "assessing" publishes the accepted record before its acknowledgement settles.
      expect(published.map((row) => row.phase)).toEqual(
        mode === "running"
          ? ["assessing", "assessing", "synchronized"]
          : ["assessing", "paused", "paused", "assessing", "assessing", "synchronized"],
      );
      // The superseded capture is never reported synchronized; the save is accepted.
      expect(status).toMatchObject({
        phase: "synchronized",
        workspace: saved.ref,
        accepted: { acceptedRevisionId: next.accepted.acceptedRevisionId },
        diagnostics: [],
      });
      expect(snapshotter.verifyCurrent).toHaveBeenNthCalledWith(
        1,
        captured,
        expect.any(AbortSignal),
      );
      expect(authoring.assess).toHaveBeenCalledTimes(1);
      expect(authoring.assess.mock.calls[0]![0]).toMatchObject({
        workspaceRevision: { ref: saved.ref },
        sourceObservation: { kind: "newer-saved-revision" },
      });
      expect(authoring.commit).toHaveBeenCalledTimes(1);
      expect(await acknowledgements.load(captured.ref.attachmentId)).toMatchObject({
        workspace: saved.ref,
        head: next.accepted.head,
      });
      await binding.detach();
    },
  );

  test("a recapture that returns the superseded capture again ends without a fault or an assessment", async () => {
    // The snapshotter contradicts itself: the folder "changed", yet the recapture is the same
    // revision. The refresh recaptures once and then ends instead of looping.
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-same-recapture"),
    }) as unknown as ResolvedDerivationContextV1;
    const acceptedSnapshot = snapshot(accepted(3, context.id), context);
    const captured = await revision(3, "export const value = 3;\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    const prior = await acknowledged(
      acknowledgements,
      blobs,
      captured,
      acceptedSnapshot.accepted.head,
    );
    const authoring = authoringHarness({ value: acceptedSnapshot }, acceptedSnapshot);
    const snapshotter = capturedSnapshotter(captured);
    vi.mocked(snapshotter.verifyCurrent).mockResolvedValue({
      outcome: Object.freeze({ kind: "changed" as const }),
      work: CAPTURE_WORK,
    });
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter,
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => acceptedSnapshot,
      acknowledgements,
      contentBlobs: blobs,
    });

    const status = await binding.start();

    expect(status).toMatchObject({
      phase: "acknowledgement-required",
      workspace: captured.ref,
      acknowledgement: prior,
      diagnostics: [],
    });
    expect(snapshotter.captureSavedRevision).toHaveBeenCalledTimes(2);
    expect(snapshotter.verifyCurrent).toHaveBeenCalledTimes(2);
    expect(authoring.assess).not.toHaveBeenCalled();
    expect(authoring.commit).not.toHaveBeenCalled();
    await binding.detach();
  });

  test("queries real saved bytes instead of trusting a cached synchronized status", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-native-sync-query-"));
    const sourcePath = join(root, "src/value.ts");
    mkdirSync(join(root, "src"));
    writeFileSync(sourcePath, "export const value = 'A';\n");
    let generation = 0;
    const activeLease: WorkspaceLease = {
      attachmentId: "native-attachment",
      bindingIncarnation: 1,
      roots: Object.freeze([{ realPath: root, projectPathPrefix: "" }]),
      token: "native-query-token",
      nextGeneration: () => {
        generation += 1;
        return generation;
      },
      release: vi.fn(async () => {}),
    };
    const portable = createPortableSavedWorkspaceSnapshotterV2({ lease: activeLease });
    const initial = await portable.captureSavedRevision(new AbortController().signal);
    if (initial.outcome.kind !== "captured") {
      throw new Error(`expected initial capture, received ${initial.outcome.kind}`);
    }
    const snapshotter: NativeWorkspaceSnapshotterV2 = {
      captureSavedRevision: vi.fn((signal) => portable.captureSavedRevision(signal)),
      verifyCurrent: vi.fn((expected, signal) => portable.verifyCurrent(expected, signal)),
      close: vi.fn(() => portable.close()),
    };
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-sync-query"),
    }) as unknown as ResolvedDerivationContextV1;
    const acceptedSnapshot = snapshot(accepted(3, context.id), context);
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(
      acknowledgements,
      blobs,
      initial.outcome.revision,
      acceptedSnapshot.accepted.head,
    );
    const advance = vi.spyOn(acknowledgements, "advance");
    const put = vi.spyOn(blobs, "put");
    const authoring = authoringHarness({ value: acceptedSnapshot }, acceptedSnapshot);
    const binding = createNativeWorkspaceBindingV2({
      lease: activeLease,
      snapshotter,
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => acceptedSnapshot,
      acknowledgements,
      contentBlobs: blobs,
    });
    try {
      const synchronized = await binding.start();
      expect(synchronized.phase).toBe("synchronized");
      const durableBefore = await acknowledgements.load(activeLease.attachmentId);
      advance.mockClear();
      put.mockClear();

      writeFileSync(sourcePath, "export const value = 'B';\n");
      const query = await binding.querySynchronization();

      expect(query).toMatchObject({
        outcome: "not-synchronized",
        status: { phase: "synchronized" },
        work: {
          capture: [
            expect.objectContaining({
              filesystem: expect.objectContaining({
                attemptsStarted: 1,
                sourceFilesRead: 2,
                sourceFilesHashed: 2,
              }),
            }),
          ],
          acknowledgement: [
            {
              phase: "load-acknowledged-input",
              loadsStarted: 1,
              loadsCompleted: 1,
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
            },
          ],
        },
      });
      expect(binding.status()).toBe(synchronized);
      expect(snapshotter.captureSavedRevision).toHaveBeenCalledOnce();
      expect(generation).toBe(2);
      expect(authoring.assess).not.toHaveBeenCalled();
      expect(authoring.commit).not.toHaveBeenCalled();
      expect(advance).not.toHaveBeenCalled();
      expect(put).not.toHaveBeenCalled();
      await expect(acknowledgements.load(activeLease.attachmentId)).resolves.toEqual(durableBefore);
      expect(new TextDecoder().decode(readFileSync(sourcePath))).toBe(
        "export const value = 'B';\n",
      );
      const acknowledgedBytes = await blobs.read(durableBefore!.sources[0]!.blobRef);
      expect(new TextDecoder().decode(acknowledgedBytes)).toBe("export const value = 'A';\n");
    } finally {
      await binding.detach();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("query uncertainty and acknowledgement mismatch preserve a valid pending confirmation", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-query-pending"),
    }) as unknown as ResolvedDerivationContextV1;
    const before = snapshot(accepted(1, context.id), context);
    const after = snapshot(accepted(2, context.id), context);
    const current = { value: before };
    const oldRevision = await revision(1, "export const value = 'A';\n");
    const changed = await revision(2, "export const value = 'B';\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, oldRevision, before.accepted.head);
    const authoring = authoringHarness(current, after);
    authoring.assess.mockImplementationOnce(async (request) => ({
      kind: "confirmation-required",
      candidate: authoring.candidateFor(request as NativeAuthoringRequestV2),
      work: EMPTY_AUTHORING_WORK,
    }));
    const snapshotter = capturedSnapshotter(changed);
    vi.mocked(snapshotter.verifyCurrent).mockResolvedValueOnce({
      outcome: Object.freeze({ kind: "cancelled" as const }),
      work: CAPTURE_WORK,
    });
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter,
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });
    const phases: string[] = [];
    binding.subscribe((status) => phases.push(status.phase));

    const awaiting = await binding.start();
    const observedPhases = [...phases];
    const cancelled = await binding.querySynchronization();
    const notSynchronized = await binding.querySynchronization();

    expect(cancelled).toMatchObject({
      outcome: "cancelled",
      status: { phase: "awaiting-confirmation", confirmation: awaiting.confirmation },
      work: { capture: [CAPTURE_WORK] },
    });
    expect(notSynchronized).toMatchObject({
      outcome: "not-synchronized",
      status: { phase: "awaiting-confirmation", confirmation: awaiting.confirmation },
      work: {
        capture: [CAPTURE_WORK],
        acknowledgement: [{ loadsStarted: 1, loadsCompleted: 1, advancesStarted: 0 }],
      },
    });
    expect(phases).toEqual(observedPhases);
    expect(binding.status()).toBe(awaiting);

    const confirmed = await binding.confirm({
      assessmentId: awaiting.confirmation!.assessmentId,
      confirmationId: "confirm-after-sync-query",
    });
    expect(confirmed.phase).toBe("synchronized");
    expect(authoring.commit).toHaveBeenCalledOnce();
    expect(snapshotter.captureSavedRevision).toHaveBeenCalledOnce();
  });

  test("a synchronization query rejects an accepted-head move during workspace verification", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-query-head-race"),
    }) as unknown as ResolvedDerivationContextV1;
    const before = snapshot(accepted(1, context.id), context);
    const after = snapshot(accepted(2, context.id), context);
    const current = { value: before };
    const captured = await revision(1, "export const value = 1;\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, captured, before.accepted.head);
    const snapshotter = capturedSnapshotter(captured);
    const authoring = authoringHarness(current, after);
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter,
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });
    const synchronized = await binding.start();
    vi.mocked(snapshotter.verifyCurrent).mockImplementationOnce(async () => {
      current.value = after;
      return currentVerification();
    });

    const query = await binding.querySynchronization();

    expect(query).toMatchObject({
      outcome: "not-synchronized",
      status: { phase: "synchronized", accepted: synchronized.accepted },
      work: {
        capture: [CAPTURE_WORK],
        acknowledgement: [{ loadsStarted: 1, loadsCompleted: 1, advancesStarted: 0 }],
      },
    });
    expect(binding.status()).toBe(synchronized);
    expect(authoring.assess).not.toHaveBeenCalled();
    expect(authoring.commit).not.toHaveBeenCalled();

    const verifyCalls = vi.mocked(snapshotter.verifyCurrent).mock.calls.length;
    const load = vi.spyOn(acknowledgements, "load");
    await binding.detach();
    const detached = await binding.querySynchronization();
    expect(detached).toMatchObject({
      outcome: "held",
      status: { phase: "detached" },
      work: { capture: [], acknowledgement: [] },
    });
    expect(snapshotter.verifyCurrent).toHaveBeenCalledTimes(verifyCalls);
    expect(load).not.toHaveBeenCalled();
  });

  test("a fresh binding incarnation requires explicit observation-gap recovery", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-fresh-incarnation"),
    }) as unknown as ResolvedDerivationContextV1;
    const acceptedSnapshot = snapshot(accepted(3, context.id), context);
    const acknowledgedRevision = await revision(7, "export const value = 3;\n");
    const restartedRevision = await revision(1, "export const value = 4;\n", 2);
    const retriedRevision = await revision(2, "export const value = 4;\n", 2);
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(
      acknowledgements,
      blobs,
      acknowledgedRevision,
      acceptedSnapshot.accepted.head,
    );
    const authoring = authoringHarness({ value: acceptedSnapshot }, acceptedSnapshot);
    authoring.recoverNative
      .mockResolvedValueOnce({
        outcome: Object.freeze({ kind: "cancelled" as const }),
        work: EMPTY_RECOVERY_WORK,
      })
      .mockResolvedValueOnce({
        outcome: Object.freeze({
          kind: "recovered" as const,
          facts: Object.freeze({
            kind: "native-reconciliation" as const,
            acceptedFacts: Object.freeze({
              projectFactSnapshotId: id("b3:", "fresh-accepted-facts"),
              derivationContextId: context.id,
            }),
            acknowledgedContentFacts: Object.freeze({
              projectFactSnapshotId: id("b3:", "fresh-acknowledged-facts"),
              derivationContextId: context.id,
            }),
          }),
        }),
        work: EMPTY_RECOVERY_WORK,
      });
    const captures = [restartedRevision, retriedRevision];
    const snapshotter: NativeWorkspaceSnapshotterV2 = {
      captureSavedRevision: vi.fn(async () => {
        const currentCapture = captures.shift()!;
        return {
          outcome:
            captures.length === 1
              ? Object.freeze({
                  kind: "observation-gap" as const,
                  reason: "cursor-lost" as const,
                  current: currentCapture,
                })
              : Object.freeze({ kind: "captured" as const, revision: currentCapture }),
          work: CAPTURE_WORK,
        };
      }),
      verifyCurrent: vi.fn(currentVerification),
      close: vi.fn(async () => {}),
    };
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(2),
      snapshotter,
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => acceptedSnapshot,
      acknowledgements,
      contentBlobs: blobs,
    });

    const status = await binding.start();
    const retried = await binding.refresh();

    expect(status).toMatchObject({
      phase: "cancelled",
      workspace: restartedRevision.ref,
      accepted: { acceptedRevisionId: acceptedSnapshot.accepted.acceptedRevisionId },
      acknowledgement: { workspace: acknowledgedRevision.ref },
      work: {
        capture: [CAPTURE_WORK],
        acknowledgement: [
          {
            phase: "load-acknowledged-input",
            loadsCompleted: 1,
            sourceBlobReadsCompleted: 1,
          },
        ],
      },
    });
    // A cancelled recovery is no fault.
    expect(status.diagnostics).toEqual([]);
    expect(retried).toMatchObject({
      phase: "synchronized",
      workspace: retriedRevision.ref,
      acknowledgement: { workspace: retriedRevision.ref },
    });
    expect(authoring.recoverNative).toHaveBeenNthCalledWith(
      1,
      {
        request: expect.objectContaining({
          sourceObservation: expect.objectContaining({ kind: "observation-gap" }),
        }),
        reason: "observation-gap",
      },
      expect.any(AbortSignal),
    );
    expect(authoring.recoverNative).toHaveBeenNthCalledWith(
      2,
      {
        request: authoring.assess.mock.calls[0]![0],
        reason: "observation-gap",
      },
      expect.any(AbortSignal),
    );
    expect(authoring.assess).toHaveBeenCalledOnce();
  });

  test("reanchors unchanged accepted content after explicit observation-gap recovery", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-gap-reanchor"),
    }) as unknown as ResolvedDerivationContextV1;
    const acceptedSnapshot = snapshot(accepted(3, context.id), context);
    const acknowledgedRevision = await revision(3, "export const value = 3;\n");
    const restartedRevision = await revision(1, "export const value = 3;\n", 2);
    expect(restartedRevision.ref.contentId).toBe(acknowledgedRevision.ref.contentId);
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(
      acknowledgements,
      blobs,
      acknowledgedRevision,
      acceptedSnapshot.accepted.head,
    );
    const authoring = authoringHarness({ value: acceptedSnapshot }, acceptedSnapshot);
    authoring.recoverNative.mockResolvedValueOnce({
      outcome: Object.freeze({
        kind: "recovered" as const,
        facts: Object.freeze({
          kind: "native-reconciliation" as const,
          acceptedFacts: Object.freeze({
            projectFactSnapshotId: id("b3:", "gap-reanchor-accepted-facts"),
            derivationContextId: context.id,
          }),
          acknowledgedContentFacts: Object.freeze({
            projectFactSnapshotId: id("b3:", "gap-reanchor-acknowledged-facts"),
            derivationContextId: context.id,
          }),
        }),
      }),
      work: EMPTY_RECOVERY_WORK,
    });
    const snapshotter: NativeWorkspaceSnapshotterV2 = {
      captureSavedRevision: vi.fn(async () => ({
        outcome: Object.freeze({
          kind: "observation-gap" as const,
          reason: "cursor-lost" as const,
          current: restartedRevision,
        }),
        work: CAPTURE_WORK,
      })),
      verifyCurrent: vi.fn(currentVerification),
      close: vi.fn(async () => {}),
    };
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(2),
      snapshotter,
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => acceptedSnapshot,
      acknowledgements,
      contentBlobs: blobs,
    });

    const status = await binding.start();

    expect(status).toMatchObject({
      phase: "synchronized",
      workspace: restartedRevision.ref,
      accepted: { acceptedRecordId: acceptedSnapshot.accepted.acceptedRecordId },
      acknowledgement: {
        workspace: restartedRevision.ref,
        head: acceptedSnapshot.accepted.head,
      },
      work: { recovery: [EMPTY_RECOVERY_WORK] },
    });
    expect(authoring.recoverNative).toHaveBeenCalledWith(
      {
        request: expect.objectContaining({
          sourceObservation: expect.objectContaining({ kind: "observation-gap" }),
        }),
        reason: "observation-gap",
      },
      expect.any(AbortSignal),
    );
    expect(authoring.assess).not.toHaveBeenCalled();
    expect(authoring.commit).not.toHaveBeenCalled();
    expect(await acknowledgements.load("native-attachment")).toMatchObject({
      workspace: restartedRevision.ref,
      head: acceptedSnapshot.accepted.head,
    });
  });

  test("identical resave advances the observed revision without semantic authoring", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-identical"),
    }) as unknown as ResolvedDerivationContextV1;
    const acceptedSnapshot = snapshot(accepted(4, context.id), context);
    const oldRevision = await revision(1, "export const value = 4;\n");
    const resaved = await revision(2, "export const value = 4;\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, oldRevision, acceptedSnapshot.accepted.head);
    const authoring = authoringHarness({ value: acceptedSnapshot }, acceptedSnapshot);
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter: capturedSnapshotter(resaved),
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => acceptedSnapshot,
      acknowledgements,
      contentBlobs: blobs,
    });

    const status = await binding.start();

    expect(status).toMatchObject({
      phase: "synchronized",
      workspace: resaved.ref,
      acknowledgement: { workspace: resaved.ref, head: acceptedSnapshot.accepted.head },
    });
    expect(authoring.assess).not.toHaveBeenCalled();
    expect(authoring.commit).not.toHaveBeenCalled();
  });

  test("an unchanged folder behind a newer accepted head waits for delivery without authoring", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-behind"),
    }) as unknown as ResolvedDerivationContextV1;
    const opening = snapshot(accepted(0, context.id), context);
    const patched = snapshot(accepted(1, context.id), context);
    const first = await revision(1, "export const value = 0;\n");
    const resaved = await revision(2, "export const value = 0;\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, first, opening.accepted.head);
    const current = { value: opening };
    const authoring = authoringHarness(current, patched);
    let captured = first;
    const snapshotter = capturedSnapshotter(first);
    vi.mocked(snapshotter.captureSavedRevision).mockImplementation(async () => ({
      outcome: Object.freeze({ kind: "captured" as const, revision: captured }),
      work: CAPTURE_WORK,
    }));
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter,
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });
    const synchronized = await binding.start();
    expect(synchronized).toMatchObject({
      phase: "synchronized",
      accepted: { head: opening.accepted.head },
    });

    // An agent revision is accepted before delivery writes it; the folder still holds the opening bytes.
    current.value = patched;
    captured = resaved;
    const status = await binding.refresh();

    expect(authoring.assess).not.toHaveBeenCalled();
    expect(authoring.commit).not.toHaveBeenCalled();
    expect(status).toMatchObject({
      phase: "synchronized",
      accepted: { head: opening.accepted.head },
      acknowledgement: { head: opening.accepted.head },
      diagnostics: [],
    });
    expect(await acknowledgements.load("native-attachment")).toMatchObject({
      head: opening.accepted.head,
    });
  });

  test("recovers an assessed cold requirement and retries the exact request", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-recovery"),
    }) as unknown as ResolvedDerivationContextV1;
    const before = snapshot(accepted(1, context.id), context);
    const after = snapshot(accepted(2, context.id), context);
    const current = { value: before };
    const oldRevision = await revision(1, "export const value = 1;\n");
    const changed = await revision(2, "export const value = 2;\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, oldRevision, before.accepted.head);
    const authoring = authoringHarness(current, after);
    authoring.assess.mockResolvedValueOnce({
      kind: "cold-required",
      reason: "incremental-resolution-proof-missing",
      work: EMPTY_AUTHORING_WORK,
    });
    authoring.recoverNative.mockResolvedValueOnce({
      outcome: {
        kind: "recovered",
        facts: {
          kind: "native-reconciliation",
          acceptedFacts: {
            projectFactSnapshotId: id("b3:", "accepted-recovery-facts"),
            derivationContextId: context.id,
          },
          acknowledgedContentFacts: {
            projectFactSnapshotId: id("b3:", "acknowledged-recovery-facts"),
            derivationContextId: context.id,
          },
        },
      },
      work: EMPTY_RECOVERY_WORK,
    });
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter: capturedSnapshotter(changed),
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });

    const status = await binding.start();

    expect(status.phase).toBe("synchronized");
    expect(authoring.assess).toHaveBeenCalledTimes(2);
    expect(authoring.assess.mock.calls[1]![0]).toBe(authoring.assess.mock.calls[0]![0]);
    expect(authoring.recoverNative).toHaveBeenCalledWith(
      {
        request: authoring.assess.mock.calls[0]![0],
        reason: "incremental-resolution-proof-missing",
      },
      expect.any(AbortSignal),
    );
    expect(status.work.recovery).toEqual([EMPTY_RECOVERY_WORK]);
  });

  test("recovers an observation gap before assessing the same captured request", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-gap"),
    }) as unknown as ResolvedDerivationContextV1;
    const before = snapshot(accepted(1, context.id), context);
    const after = snapshot(accepted(2, context.id), context);
    const current = { value: before };
    const oldRevision = await revision(1, "export const value = 1;\n");
    const changed = await revision(2, "export const value = 2;\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, oldRevision, before.accepted.head);
    const authoring = authoringHarness(current, after);
    authoring.recoverNative.mockResolvedValueOnce({
      outcome: {
        kind: "recovered",
        facts: {
          kind: "native-reconciliation",
          acceptedFacts: {
            projectFactSnapshotId: id("b3:", "accepted-gap-facts"),
            derivationContextId: context.id,
          },
          acknowledgedContentFacts: {
            projectFactSnapshotId: id("b3:", "acknowledged-gap-facts"),
            derivationContextId: context.id,
          },
        },
      },
      work: EMPTY_RECOVERY_WORK,
    });
    const snapshotter: NativeWorkspaceSnapshotterV2 = {
      captureSavedRevision: vi.fn(async () => ({
        outcome: Object.freeze({
          kind: "observation-gap" as const,
          reason: "cursor-lost" as const,
          current: changed,
        }),
        work: CAPTURE_WORK,
      })),
      verifyCurrent: vi.fn(currentVerification),
      close: vi.fn(async () => {}),
    };
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter,
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });

    const status = await binding.start();

    expect(status.phase).toBe("synchronized");
    expect(authoring.recoverNative).toHaveBeenCalledWith(
      {
        request: authoring.assess.mock.calls[0]![0],
        reason: "observation-gap",
      },
      expect.any(AbortSignal),
    );
    expect(authoring.recoverNative.mock.invocationCallOrder[0]).toBeLessThan(
      authoring.assess.mock.invocationCallOrder[0]!,
    );
    expect(status.work.capture).toEqual([CAPTURE_WORK, CAPTURE_WORK, CAPTURE_WORK]);
    expect(status.work.recovery).toEqual([EMPTY_RECOVERY_WORK]);
  });

  test("an A to B to A resave makes the B confirmation stale", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-aba"),
    }) as unknown as ResolvedDerivationContextV1;
    const acceptedSnapshot = snapshot(accepted(1, context.id), context);
    const original = await revision(1, "export const value = 'A';\n");
    const changed = await revision(2, "export const value = 'B';\n");
    const restored = await revision(3, "export const value = 'A';\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, original, acceptedSnapshot.accepted.head);
    const current = { value: acceptedSnapshot };
    const authoring = authoringHarness(current, acceptedSnapshot);
    let pendingCandidate: ProjectAuthoringCandidateV2 | undefined;
    authoring.assess.mockImplementationOnce(async (request) => {
      const candidate = authoring.candidateFor(request as NativeAuthoringRequestV2);
      pendingCandidate = candidate;
      return { kind: "confirmation-required", candidate, work: EMPTY_AUTHORING_WORK };
    });
    const captures = [changed, restored];
    const snapshotter: NativeWorkspaceSnapshotterV2 = {
      captureSavedRevision: vi.fn(async () => ({
        outcome: Object.freeze({ kind: "captured" as const, revision: captures.shift()! }),
        work: CAPTURE_WORK,
      })),
      verifyCurrent: vi.fn(currentVerification),
      close: vi.fn(async () => {}),
    };
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter,
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });

    const awaiting = await binding.start();
    const restoredStatus = await binding.refresh();
    const stale = await binding.confirm({
      assessmentId: awaiting.confirmation!.assessmentId,
      confirmationId: "confirm-B",
    });

    expect(awaiting.phase).toBe("awaiting-confirmation");
    expect(restoredStatus).toMatchObject({
      phase: "synchronized",
      workspace: restored.ref,
      acknowledgement: { workspace: restored.ref },
    });
    expect(stale.phase).toBe("stale");
    expect(authoring.assess).toHaveBeenCalledOnce();
    expect(authoring.commit).not.toHaveBeenCalled();
    expect(restoredStatus.work.authoring).toEqual([EMPTY_AUTHORING_WORK]);
    expect(projectAuthoringLifecycle.abandon).toHaveBeenCalledOnce();
    expect(projectAuthoringLifecycle.abandon).toHaveBeenCalledWith(
      authoring.authoring,
      pendingCandidate,
    );
  });

  test("confirmation recaptures and rejects a suppressed B to A notification", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-confirm-recapture"),
    }) as unknown as ResolvedDerivationContextV1;
    const acceptedSnapshot = snapshot(accepted(1, context.id), context);
    const original = await revision(1, "export const value = 'A';\n");
    const changed = await revision(2, "export const value = 'B';\n");
    const restored = await revision(3, "export const value = 'A';\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, original, acceptedSnapshot.accepted.head);
    const current = { value: acceptedSnapshot };
    const authoring = authoringHarness(current, acceptedSnapshot);
    let pendingCandidate: ProjectAuthoringCandidateV2 | undefined;
    authoring.assess.mockImplementationOnce(async (request) => {
      const candidate = authoring.candidateFor(request as NativeAuthoringRequestV2);
      pendingCandidate = candidate;
      return { kind: "confirmation-required", candidate, work: EMPTY_AUTHORING_WORK };
    });
    const captures = [changed, restored];
    const snapshotter: NativeWorkspaceSnapshotterV2 = {
      captureSavedRevision: vi.fn(async () => ({
        outcome: Object.freeze({ kind: "captured" as const, revision: captures.shift()! }),
        work: CAPTURE_WORK,
      })),
      verifyCurrent: vi.fn(async (_expected) => ({
        outcome: Object.freeze({ kind: "changed" as const }),
        work: CAPTURE_WORK,
      })),
      close: vi.fn(async () => {}),
    };
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter,
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });

    const awaiting = await binding.start();
    const stale = await binding.confirm({
      assessmentId: awaiting.confirmation!.assessmentId,
      confirmationId: "confirm-suppressed-B",
    });

    expect(stale).toMatchObject({ phase: "stale", workspace: changed.ref });
    expect(stale.work.capture).toEqual([CAPTURE_WORK]);
    expect(snapshotter.captureSavedRevision).toHaveBeenCalledOnce();
    expect(snapshotter.verifyCurrent).toHaveBeenCalledWith(changed, expect.any(AbortSignal));
    expect(restored.ref.contentId).toBe(original.ref.contentId);
    expect(authoring.commit).not.toHaveBeenCalled();
    expect(stale.work.authoring).toEqual([EMPTY_AUTHORING_WORK]);
    expect(projectAuthoringLifecycle.abandon).toHaveBeenCalledOnce();
    expect(projectAuthoringLifecycle.abandon).toHaveBeenCalledWith(
      authoring.authoring,
      pendingCandidate,
    );
  });

  test("a thrown confirmation verification releases the selected candidate", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-confirm-verification-throw"),
    }) as unknown as ResolvedDerivationContextV1;
    const acceptedSnapshot = snapshot(accepted(1, context.id), context);
    const original = await revision(1, "export const value = 'A';\n");
    const changed = await revision(2, "export const value = 'B';\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, original, acceptedSnapshot.accepted.head);
    const current = { value: acceptedSnapshot };
    const authoring = authoringHarness(current, acceptedSnapshot);
    let pendingCandidate: ProjectAuthoringCandidateV2 | undefined;
    authoring.assess.mockImplementationOnce(async (request) => {
      const candidate = authoring.candidateFor(request as NativeAuthoringRequestV2);
      pendingCandidate = candidate;
      return { kind: "confirmation-required", candidate, work: EMPTY_AUTHORING_WORK };
    });
    const snapshotter = capturedSnapshotter(changed);
    const verificationFailure = new TypeError("confirmation freshness failed");
    vi.mocked(snapshotter.verifyCurrent).mockRejectedValueOnce(verificationFailure);
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter,
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });

    const awaiting = await binding.start();
    const held = await binding.confirm({
      assessmentId: awaiting.confirmation!.assessmentId,
      confirmationId: "confirm-verification-throw",
    });

    expect(held).toMatchObject({
      phase: "held",
      diagnostics: [verificationFailure],
      work: { authoring: [EMPTY_AUTHORING_WORK] },
    });
    expect(authoring.commit).not.toHaveBeenCalled();
    expect(projectAuthoringLifecycle.abandon).toHaveBeenCalledOnce();
    expect(projectAuthoringLifecycle.abandon).toHaveBeenCalledWith(
      authoring.authoring,
      pendingCandidate,
    );
  });

  test("real portable capture and Chokidar confirm unchanged exact saved bytes", async () => {
    const root = mkdtempSync(join(tmpdir(), "karst-native-confirm-"));
    const sourcePath = join(root, "src/value.ts");
    mkdirSync(join(root, "src"));
    writeFileSync(sourcePath, "export const value = 'A';\n");
    let generation = 0;
    const activeLease: WorkspaceLease = {
      attachmentId: "native-attachment",
      bindingIncarnation: 1,
      roots: Object.freeze([{ realPath: root, projectPathPrefix: "" }]),
      token: "native-confirm-token",
      nextGeneration: () => {
        generation += 1;
        return generation;
      },
      release: vi.fn(async () => {}),
    };
    const snapshotter = createPortableSavedWorkspaceSnapshotterV2({ lease: activeLease });
    const initialAttempt = await snapshotter.captureSavedRevision(new AbortController().signal);
    if (initialAttempt.outcome.kind !== "captured") {
      throw new Error(`expected initial capture, received ${initialAttempt.outcome.kind}`);
    }
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-real-confirm"),
    }) as unknown as ResolvedDerivationContextV1;
    const before = snapshot(accepted(1, context.id), context);
    const after = snapshot(accepted(2, context.id), context);
    const current = { value: before };
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(
      acknowledgements,
      blobs,
      initialAttempt.outcome.revision,
      before.accepted.head,
    );
    writeFileSync(sourcePath, "export const value = 'B';\n");
    const authoring = authoringHarness(current, after);
    authoring.assess.mockImplementationOnce(async (request) => ({
      kind: "confirmation-required",
      candidate: authoring.candidateFor(request as NativeAuthoringRequestV2),
      work: EMPTY_AUTHORING_WORK,
    }));
    const binding = createNativeChokidarWorkspaceBindingV2({
      lease: activeLease,
      snapshotter,
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });
    try {
      const awaiting = await binding.start();
      expect(awaiting.phase).toBe("awaiting-confirmation");
      const confirmed = await binding.confirm({
        assessmentId: awaiting.confirmation!.assessmentId,
        confirmationId: "confirm-real-portable",
      });

      expect(confirmed.phase).toBe("synchronized");
      expect(confirmed.work.capture).toHaveLength(2);
      expect(confirmed.work.capture[0]!.filesystem.attemptsStarted).toBe(1);
      expect(authoring.commit).toHaveBeenCalledOnce();
      expect(generation).toBe(2);

      expect(binding.pause().phase).toBe("paused");
      const pausedCurrent = await binding.querySynchronization();
      expect(pausedCurrent).toMatchObject({
        outcome: "synchronized",
        status: { phase: "paused" },
        work: {
          capture: [
            expect.objectContaining({
              filesystem: expect.objectContaining({ attemptsStarted: 1 }),
            }),
          ],
          acknowledgement: [{ loadsStarted: 1, loadsCompleted: 1, advancesStarted: 0 }],
        },
      });
      expect(binding.status().phase).toBe("paused");
      writeFileSync(sourcePath, "export const value = 'C';\n");
      const queried = await binding.querySynchronization();
      expect(queried).toMatchObject({
        outcome: "not-synchronized",
        status: { phase: "paused" },
        work: {
          capture: [
            expect.objectContaining({
              filesystem: expect.objectContaining({
                attemptsStarted: 1,
                sourceFilesRead: 2,
                sourceFilesHashed: 2,
              }),
            }),
          ],
          acknowledgement: [{ loadsStarted: 1, loadsCompleted: 1, advancesStarted: 0 }],
        },
      });
      expect(binding.status().phase).toBe("paused");
      expect(authoring.commit).toHaveBeenCalledOnce();

      const installer = { install: vi.fn() };
      const forwarded = await binding.installAccepted({
        material: Object.freeze({}) as never,
        installer: installer as never,
      });
      expect(forwarded.status.phase).toBe("paused");
      expect(forwarded.targetWork).toMatchObject({
        acceptedCodecCallsStarted: 0,
        acceptedCodecCallsCompleted: 0,
        intentCodecCallsStarted: 0,
        intentCodecCallsCompleted: 0,
      });
      expect(installer.install).not.toHaveBeenCalled();
    } finally {
      await binding.detach();
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);

  test("detach releases an unconfirmed candidate after prior binding work", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-detach-pending-confirmation"),
    }) as unknown as ResolvedDerivationContextV1;
    const acceptedSnapshot = snapshot(accepted(1, context.id), context);
    const original = await revision(1, "export const value = 'A';\n");
    const changed = await revision(2, "export const value = 'B';\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, original, acceptedSnapshot.accepted.head);
    const current = { value: acceptedSnapshot };
    const authoring = authoringHarness(current, acceptedSnapshot);
    let pendingCandidate: ProjectAuthoringCandidateV2 | undefined;
    authoring.assess.mockImplementationOnce(async (request) => {
      const candidate = authoring.candidateFor(request as NativeAuthoringRequestV2);
      pendingCandidate = candidate;
      return { kind: "confirmation-required", candidate, work: EMPTY_AUTHORING_WORK };
    });
    const activeLease = lease();
    const binding = createNativeWorkspaceBindingV2({
      lease: activeLease,
      snapshotter: capturedSnapshotter(changed),
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });
    expect((await binding.start()).phase).toBe("awaiting-confirmation");

    const detached = await binding.detach();

    expect(detached).toMatchObject({
      phase: "detached",
      workspace: changed.ref,
      work: { authoring: [EMPTY_AUTHORING_WORK] },
    });
    expect(projectAuthoringLifecycle.abandon).toHaveBeenCalledOnce();
    expect(projectAuthoringLifecycle.abandon).toHaveBeenCalledWith(
      authoring.authoring,
      pendingCandidate,
    );
    expect(activeLease.release).toHaveBeenCalledOnce();
  });

  test("detach waits for a blocked confirmation commit and remains terminal", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-detach"),
    }) as unknown as ResolvedDerivationContextV1;
    const before = snapshot(accepted(1, context.id), context);
    const after = snapshot(accepted(2, context.id), context);
    const current = { value: before };
    const oldRevision = await revision(1, "export const value = 1;\n");
    const changed = await revision(2, "export const value = 2;\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, oldRevision, before.accepted.head);
    const authoring = authoringHarness(current, after);
    authoring.assess.mockImplementationOnce(async (request) => ({
      kind: "confirmation-required",
      candidate: authoring.candidateFor(request as NativeAuthoringRequestV2),
      work: EMPTY_AUTHORING_WORK,
    }));
    const commitEntered = deferred();
    const releaseCommit = deferred();
    authoring.commit.mockImplementationOnce(async () => {
      commitEntered.resolve();
      await releaseCommit.promise;
      current.value = after;
      return {
        kind: "accepted",
        accepted: after.accepted,
        annotationAtAcceptance: annotationAtAcceptance(after.accepted),
        work: EMPTY_AUTHORING_WORK,
      };
    });
    const activeLease = lease();
    const binding = createNativeWorkspaceBindingV2({
      lease: activeLease,
      snapshotter: capturedSnapshotter(changed),
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });
    const phases: string[] = [];
    binding.subscribe((status) => phases.push(status.phase));
    const awaiting = await binding.start();
    const confirming = binding.confirm({
      assessmentId: awaiting.confirmation!.assessmentId,
      confirmationId: "confirm-before-detach",
    });
    await commitEntered.promise;

    const detaching = binding.detach();
    await Promise.resolve();
    expect(activeLease.release).not.toHaveBeenCalled();
    releaseCommit.resolve();
    const confirmed = await confirming;
    const detached = await detaching;

    expect(confirmed.phase).toBe("detached");
    expect(confirmed.work.capture).toEqual([CAPTURE_WORK, CAPTURE_WORK]);
    expect(confirmed.work.authoring).toEqual([EMPTY_AUTHORING_WORK]);
    expect(detached.phase).toBe("detached");
    expect(detached.work).toBe(confirmed.work);
    expect(binding.status().phase).toBe("detached");
    expect(activeLease.release).toHaveBeenCalledOnce();
    expect(phases.at(-1)).toBe("detached");
    expect(phases.slice(phases.lastIndexOf("detached") + 1)).toEqual([]);
  });

  test("post-ack verification refuses synchronization when disk changes during commit", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-post-ack-disk-race"),
    }) as unknown as ResolvedDerivationContextV1;
    const before = snapshot(accepted(1, context.id), context);
    const after = snapshot(accepted(2, context.id), context);
    const current = { value: before };
    const oldRevision = await revision(1, "export const value = 1;\n");
    const changed = await revision(2, "export const value = 2;\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, oldRevision, before.accepted.head);
    const authoring = authoringHarness(current, after);
    authoring.assess.mockImplementationOnce(async (request) => ({
      kind: "confirmation-required",
      candidate: authoring.candidateFor(request as NativeAuthoringRequestV2),
      work: EMPTY_AUTHORING_WORK,
    }));
    const commitEntered = deferred();
    const releaseCommit = deferred();
    let diskChanged = false;
    authoring.commit.mockImplementationOnce(async () => {
      commitEntered.resolve();
      await releaseCommit.promise;
      current.value = after;
      return {
        kind: "accepted",
        accepted: after.accepted,
        annotationAtAcceptance: annotationAtAcceptance(after.accepted),
        work: EMPTY_AUTHORING_WORK,
      };
    });
    const snapshotter = capturedSnapshotter(changed);
    vi.mocked(snapshotter.verifyCurrent).mockImplementation(async () => ({
      outcome: Object.freeze({ kind: diskChanged ? ("changed" as const) : ("current" as const) }),
      work: CAPTURE_WORK,
    }));
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter,
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });
    const awaiting = await binding.start();
    const confirming = binding.confirm({
      assessmentId: awaiting.confirmation!.assessmentId,
      confirmationId: "confirm-before-disk-race",
    });
    await commitEntered.promise;
    diskChanged = true;
    releaseCommit.resolve();

    const settled = await confirming;
    expect(settled.phase).toBe("acknowledgement-required");
    // The save after commit is a newer save left to native authoring, not a fault.
    expect(settled.diagnostics).toEqual([]);
    expect(settled.work.capture).toEqual([CAPTURE_WORK, CAPTURE_WORK]);
    expect(snapshotter.verifyCurrent).toHaveBeenCalledTimes(2);
    await expect(acknowledgements.load(oldRevision.ref.attachmentId)).resolves.toMatchObject({
      workspace: changed.ref,
      head: after.accepted.head,
    });
  });

  test("pause fences a blocked refresh from republishing an active phase", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-pause"),
    }) as unknown as ResolvedDerivationContextV1;
    const currentSnapshot = snapshot(accepted(1, context.id), context);
    const captured = await revision(1, "export const value = 1;\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, captured, currentSnapshot.accepted.head);
    const captureEntered = deferred();
    const releaseCapture = deferred();
    const snapshotter: NativeWorkspaceSnapshotterV2 = {
      captureSavedRevision: vi.fn(async () => {
        captureEntered.resolve();
        await releaseCapture.promise;
        return {
          outcome: Object.freeze({ kind: "captured" as const, revision: captured }),
          work: CAPTURE_WORK,
        };
      }),
      verifyCurrent: vi.fn(currentVerification),
      close: vi.fn(async () => {}),
    };
    const authoring = authoringHarness({ value: currentSnapshot }, currentSnapshot);
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter,
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => currentSnapshot,
      acknowledgements,
      contentBlobs: blobs,
    });

    const starting = binding.start();
    await captureEntered.promise;
    expect(binding.pause().phase).toBe("paused");
    releaseCapture.resolve();
    const completed = await starting;

    expect(completed.phase).toBe("paused");
    expect(binding.status().phase).toBe("paused");
    expect(completed.work.capture).toEqual([CAPTURE_WORK, CAPTURE_WORK]);
  });

  test("resume reconciles a save observed by a paused refresh still in flight", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-resume"),
    }) as unknown as ResolvedDerivationContextV1;
    const before = snapshot(accepted(1, context.id), context);
    const after = snapshot(accepted(2, context.id), context);
    const current = { value: before };
    const oldRevision = await revision(1, "export const value = 1;\n");
    const resaved = await revision(2, "export const value = 2;\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, oldRevision, before.accepted.head);
    let saved = oldRevision;
    let gate: Promise<void> | null = null;
    const captureEntered = deferred();
    const releaseCapture = deferred();
    const snapshotter: NativeWorkspaceSnapshotterV2 = {
      captureSavedRevision: vi.fn(async () => {
        if (gate !== null) {
          const blocked = gate;
          gate = null;
          captureEntered.resolve();
          await blocked;
        }
        return {
          outcome: Object.freeze({ kind: "captured" as const, revision: saved }),
          work: CAPTURE_WORK,
        };
      }),
      verifyCurrent: vi.fn(currentVerification),
      close: vi.fn(async () => {}),
    };
    const authoring = authoringHarness(current, after);
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter,
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });
    await binding.start();
    binding.pause();

    saved = resaved;
    gate = releaseCapture.promise;
    const observing = binding.refresh();
    await captureEntered.promise;
    const resuming = binding.resume();
    releaseCapture.resolve();

    expect((await observing).phase).toBe("paused");
    expect(await resuming).toMatchObject({ phase: "synchronized", workspace: resaved.ref });
    expect(authoring.assess).toHaveBeenCalledOnce();
  });

  test("a save that joins a refresh after its capture is assessed by one more refresh", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-join"),
    }) as unknown as ResolvedDerivationContextV1;
    const before = snapshot(accepted(1, context.id), context);
    const after = snapshot(accepted(2, context.id), context);
    const current = { value: before };
    const oldRevision = await revision(1, "export const value = 1;\n");
    const resaved = await revision(2, "export const value = 2;\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(acknowledgements, blobs, oldRevision, before.accepted.head);
    let saved = oldRevision;
    let gate: Promise<void> | null = null;
    const captureEntered = deferred();
    const releaseCapture = deferred();
    const snapshotter: NativeWorkspaceSnapshotterV2 = {
      captureSavedRevision: vi.fn(async () => {
        // The bytes are read before the save lands; the run returns them after it.
        const read = saved;
        if (gate !== null) {
          const blocked = gate;
          gate = null;
          captureEntered.resolve();
          await blocked;
        }
        return {
          outcome: Object.freeze({ kind: "captured" as const, revision: read }),
          work: CAPTURE_WORK,
        };
      }),
      verifyCurrent: vi.fn(currentVerification),
      close: vi.fn(async () => {}),
    };
    const authoring = authoringHarness(current, after);
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter,
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });
    await binding.start();

    gate = releaseCapture.promise;
    const running = binding.refresh();
    await captureEntered.promise;
    saved = resaved;
    const joined = binding.refresh();
    expect(joined).toBe(running);
    releaseCapture.resolve();

    // The joined run captured the old bytes and settles on them.
    expect(await running).toMatchObject({ phase: "synchronized", workspace: oldRevision.ref });
    // Nothing else is asked for: the binding refreshes once more and authors the save.
    await vi.waitFor(() =>
      expect(binding.status()).toMatchObject({ phase: "synchronized", workspace: resaved.ref }),
    );
    expect(authoring.assess).toHaveBeenCalledOnce();
  });

  test("a head move during acknowledgement settlement cannot publish synchronization", async () => {
    const context = Object.freeze({
      id: id("dc1_b3:", "native-context-ack-race"),
    }) as unknown as ResolvedDerivationContextV1;
    const before = snapshot(accepted(1, context.id), context);
    const after = snapshot(accepted(2, context.id), context);
    const current = { value: before };
    const oldRevision = await revision(1, "export const value = 1;\n");
    const resaved = await revision(2, "export const value = 1;\n");
    const blobs = new MemorySourceBlobStore();
    const durable = new MemoryProjectContentAcknowledgementStore(blobs);
    await acknowledged(durable, blobs, oldRevision, before.accepted.head);
    const advanceEntered = deferred();
    const releaseAdvance = deferred();
    const acknowledgements: ProjectContentAcknowledgementStore = {
      load: (attachmentId) => durable.load(attachmentId),
      async advance(expected, next) {
        advanceEntered.resolve();
        await releaseAdvance.promise;
        return durable.advance(expected, next);
      },
    };
    const authoring = authoringHarness(current, after);
    const binding = createNativeWorkspaceBindingV2({
      lease: lease(),
      snapshotter: capturedSnapshotter(resaved),
      authoring: authoring.authoring,
      recovery: authoring.recovery,
      acceptedSnapshot: async () => current.value,
      acknowledgements,
      contentBlobs: blobs,
    });

    const starting = binding.start();
    await advanceEntered.promise;
    current.value = after;
    releaseAdvance.resolve();
    const status = await starting;

    expect(status).toMatchObject({
      phase: "acknowledgement-required",
      accepted: { acceptedRevisionId: after.accepted.acceptedRevisionId },
      acknowledgement: { workspace: resaved.ref, head: before.accepted.head },
    });
    expect(authoring.assess).not.toHaveBeenCalled();
    await expect(durable.load(resaved.ref.attachmentId)).resolves.toMatchObject({
      workspace: resaved.ref,
      head: before.accepted.head,
    });
  });
});
