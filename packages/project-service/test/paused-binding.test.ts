import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sourceContentHash } from "@karst/nf-transform/project-correspondence";
import { buildCanonicalProjectSource } from "@karst/atlas";
import type { NativeAcceptedProjectHistory } from "@karst/authoring/project-session";
import type {
  NativeWorkspaceBindingStatusV2,
  NativeWorkspaceBindingV2,
} from "../../authoring/src/native-workspace-binding-contracts.js";
import type { AcceptedProjectRevisionV3 } from "../../authoring/src/project-revision-values.js";
import {
  canonicalProjectContentAcknowledgement,
  canonicalSavedWorkspaceRevisionV2,
  savedWorkspaceContentIdV2,
} from "../../authoring/src/project-preparation-foundation.js";
import { createNativeWorkspaceBindingV2 } from "../../authoring/src/native-workspace-binding.js";
import { MemoryProjectContentAcknowledgementStore } from "../../authoring/src/source-acknowledgement-store.js";
import { MemorySourceBlobStore } from "../../authoring/src/source-blob-store.js";

import type { ProjectActivityEventV1 } from "../src/activity.js";
import type { ProjectSourceStores } from "../src/bootstrap.js";
import { startProjectWorkspaceCoordinator } from "../src/paused-binding.js";
import type { FinalAuthoringDeliveryV1 } from "../src/project-authoring-invocation.js";
import {
  ProjectAuthoringNotReadyError,
  type ProjectAuthoringHostV2,
} from "../src/project-authoring-host.js";
import type { ValidatedProjectRoot } from "../src/project-root.js";

/** A retained normal form without collections: restores in these tests change no shape. */
const NO_COLLECTIONS = { material: [], nodes: [] };

const nativeTransport = vi.hoisted(() => ({
  create: vi.fn(),
  plan: vi.fn(),
}));

vi.mock("@karst/authoring/project-workspace", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@karst/authoring/project-workspace")>()),
  createNativeChokidarWorkspaceBindingV2: nativeTransport.create,
  nativeWorkspaceAcceptedInstallationPlanV2: nativeTransport.plan,
}));

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function acceptedFixture(): AcceptedProjectRevisionV3 {
  return Object.freeze({
    admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    acceptedRevisionId: `apr2_b3:${"1".repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${"2".repeat(32)}`,
    deliveryIntentId: `pdi4_b3:${"3".repeat(32)}`,
    head: Object.freeze({
      sessionId: "paused-binding-session",
      walEpoch: "paused-binding-epoch",
      seq: 1,
      projectId: `npr2_b3:${"4".repeat(32)}`,
    }),
  }) as AcceptedProjectRevisionV3;
}

function statusFixture(accepted: AcceptedProjectRevisionV3): NativeWorkspaceBindingStatusV2 {
  return Object.freeze({
    phase: "synchronized",
    workspace: null,
    accepted: Object.freeze({
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
      head: accepted.head,
    }),
    acknowledgement: null,
    candidateKey: null,
    confirmation: null,
    coldReason: null,
    diagnostics: Object.freeze([]),
    work: Object.freeze({
      capture: Object.freeze([]),
      authoring: Object.freeze([]),
      acknowledgement: Object.freeze([]),
      recovery: Object.freeze([]),
    }),
  });
}

function bindingFixture(
  status: NativeWorkspaceBindingStatusV2,
  resumed: NativeWorkspaceBindingStatusV2 = status,
  confirmed: NativeWorkspaceBindingStatusV2 = status,
) {
  const listeners = new Set<(value: NativeWorkspaceBindingStatusV2) => void>();
  let current = status;
  const publish = (next: NativeWorkspaceBindingStatusV2) => {
    current = next;
    for (const listener of [...listeners]) listener(next);
    return next;
  };
  const binding = Object.freeze({
    start: vi.fn(async () => status),
    refresh: vi.fn(async () => status),
    pause: vi.fn(() => status),
    resume: vi.fn(async () => resumed),
    adoptAdmittedCapture: vi.fn(async () => status),
    // The real binding publishes its confirmation terminal, as every other
    // lifecycle operation does.
    confirm: vi.fn(async () => publish(confirmed)),
    installAccepted: vi.fn(),
    querySynchronization: vi.fn(),
    status: vi.fn(() => current),
    subscribe: vi.fn((listener: (value: NativeWorkspaceBindingStatusV2) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }),
    detach: vi.fn(async () => status),
  }) as NativeWorkspaceBindingV2;
  return Object.freeze({
    binding,
    emit(next: NativeWorkspaceBindingStatusV2 = status) {
      publish(next);
    },
  });
}

function successfulDelivery(accepted: AcceptedProjectRevisionV3): FinalAuthoringDeliveryV1 {
  return Object.freeze({
    sourceSynchronization: Object.freeze({
      kind: "synchronized",
      acceptedHead: accepted.head,
    }),
    application: Object.freeze({ kind: "inactive" }),
    servedPromotion: Object.freeze({ kind: "none" }),
  });
}

afterEach(() => {
  vi.useRealTimers();
  nativeTransport.create.mockReset();
  nativeTransport.plan.mockReset();
});

describe("final project workspace coordinator delivery scheduling", () => {
  it("starts delivery at acceptance while the folder acknowledgement is still settling", async () => {
    const encoder = new TextEncoder();
    const revisionOf = async (generation: number, text: string) => {
      const bytes = encoder.encode(text);
      const contentHash = await sourceContentHash(bytes);
      return canonicalSavedWorkspaceRevisionV2({
        revision: 2,
        ref: {
          attachmentId: "project-source",
          bindingIncarnation: 1,
          generation,
          contentId: savedWorkspaceContentIdV2(
            [{ canonicalPath: "src/value.ts", contentHash }],
            [],
          ),
        },
        watchCursors: [{ adapter: "portable-full-rescan-v1", cursor: `cursor:${generation}` }],
        sources: [
          {
            canonicalPath: "src/value.ts",
            contentHash,
            bytes,
            scriptSnapshot: {
              getText: (start: number, end: number) => text.slice(start, end),
              getLength: () => text.length,
              getChangeRange: () => undefined,
            },
          },
        ],
        assets: [],
      });
    };
    const context = Object.freeze({ id: `dc1_b3:${"8".repeat(32)}` });
    const first = Object.freeze({
      ...acceptedFixture(),
      derivationAuthority: Object.freeze({
        kind: "derivation-context",
        derivationContextId: context.id,
      }),
    }) as AcceptedProjectRevisionV3;
    const second: AcceptedProjectRevisionV3 = Object.freeze({
      ...first,
      acceptedRevisionId: `apr2_b3:${"5".repeat(32)}`,
      acceptedRecordId: `aprr3_b3:${"6".repeat(32)}`,
      deliveryIntentId: `pdi4_b3:${"7".repeat(32)}`,
      head: Object.freeze({ ...first.head, seq: 2 }),
    }) as AcceptedProjectRevisionV3;
    const snapshotOf = (accepted: AcceptedProjectRevisionV3) =>
      Object.freeze({
        accepted,
        derivationContext: context,
      }) as never;
    const previous = await revisionOf(1, "export const value = 1;\n");
    const saved = await revisionOf(2, "export const value = 2;\n");
    const blobs = new MemorySourceBlobStore();
    const acknowledgements = new MemoryProjectContentAcknowledgementStore(blobs);
    const stored = await blobs.put(previous.sources[0]!.bytes);
    await acknowledgements.advance(
      null,
      canonicalProjectContentAcknowledgement({
        revision: 2,
        attachmentId: "project-source",
        workspace: previous.ref,
        head: first.head,
        sources: [
          {
            canonicalPath: "src/value.ts",
            contentHash: previous.sources[0]!.contentHash,
            blobRef: stored.blobRef,
            origin: "end-user",
            generationTier: "end-user",
          },
        ],
        assets: [],
        observationProof: previous.watchCursors[0]!,
      }),
    );
    const advanceEntered = deferred();
    const advanceGate = deferred();
    const advance = acknowledgements.advance.bind(acknowledgements);
    const advanceSpy = vi
      .spyOn(acknowledgements, "advance")
      .mockImplementation(async (expected, next) => {
        advanceEntered.resolve();
        await advanceGate.promise;
        return advance(expected, next);
      });
    let accepted = first;
    let delivery: "complete" | "pending" = "complete";
    let folder = previous;
    const lease = Object.freeze({
      attachmentId: "project-source",
      bindingIncarnation: 1,
      roots: Object.freeze([{ realPath: "/paused-binding-test", projectPathPrefix: "" }]),
      token: "paused-binding-test",
      nextGeneration: () => 1,
      release: async () => undefined,
    });
    const commit = vi.fn(async () => {
      accepted = second;
      delivery = "pending";
      return Object.freeze({
        kind: "accepted" as const,
        accepted: second,
        annotationAtAcceptance: Object.freeze({}),
        work: Object.freeze({}),
      });
    });
    nativeTransport.create.mockImplementation(() =>
      createNativeWorkspaceBindingV2({
        lease,
        snapshotter: {
          captureSavedRevision: vi.fn(async () => ({
            outcome: Object.freeze({ kind: "captured" as const, revision: folder }),
            work: Object.freeze({}) as never,
          })),
          verifyCurrent: vi.fn(async () => ({
            outcome: Object.freeze({ kind: "current" as const }),
            work: Object.freeze({}) as never,
          })),
          close: vi.fn(async () => {}),
        },
        authoring: {
          assess: vi.fn(async (request: { readonly workspaceRevision: typeof saved }) => ({
            kind: "ready" as const,
            candidate: Object.freeze({
              nativeContent: Object.freeze({
                workspace: request.workspaceRevision.ref,
                disposition: "exact-captured",
              }),
              gate: Object.freeze({
                kind: "allow",
                assessment: Object.freeze({
                  assessmentId: `aa2_b3:${"9".repeat(32)}`,
                  diagnostics: Object.freeze([]),
                }),
              }),
            }),
            work: Object.freeze({}),
          })),
          commit,
        } as never,
        recovery: { recoverNative: vi.fn() } as never,
        acceptedSnapshot: async () => snapshotOf(accepted),
        acknowledgements,
        contentBlobs: blobs,
      }),
    );
    const history = Object.freeze({
      accepted: () => accepted,
      deliveryStatus: () => Object.freeze({ kind: delivery, accepted }),
    }) as unknown as NativeAcceptedProjectHistory;
    const delivered = deferred();
    const onAccepted = vi.fn(async (selected: AcceptedProjectRevisionV3) => {
      delivered.resolve();
      delivery = "complete";
      return successfulDelivery(selected);
    });
    const coordinator = await startProjectWorkspaceCoordinator({
      project: Object.freeze({ root: "/paused-binding-test" }) as ValidatedProjectRoot,
      stores: Object.freeze({
        lease,
        acknowledgements,
        blobs,
        snapshotter: Object.freeze({}),
        close: async () => undefined,
      }) as unknown as ProjectSourceStores,
      host: Object.freeze({}) as ProjectAuthoringHostV2,
      history,
      derivationContext: async () => {
        throw new Error("unused derivation context");
      },
      onAccepted,
    });
    try {
      expect(commit).not.toHaveBeenCalled();
      folder = saved;
      const writer = coordinator.enterFilesystemWriter();
      await advanceEntered.promise;
      await delivered.promise;
      // Delivery of the accepted record started while its acknowledgement advance is pending.
      expect(onAccepted).toHaveBeenCalledExactlyOnceWith(second);
      expect(coordinator.status()).toMatchObject({
        phase: "assessing",
        accepted: { acceptedRecordId: second.acceptedRecordId },
        acknowledgement: { head: first.head },
      });
      expect(coordinator.correspondence).not.toBe("synchronized");
      advanceGate.resolve();
      await writer;
      expect(coordinator.status()).toMatchObject({
        phase: "synchronized",
        accepted: { acceptedRecordId: second.acceptedRecordId },
        acknowledgement: { workspace: saved.ref, head: second.head },
      });
      expect(advanceSpy).toHaveBeenCalledOnce();
      expect(onAccepted).toHaveBeenCalledOnce();
    } finally {
      advanceGate.resolve();
      await coordinator.close();
    }
  });

  it.each(
    (
      [
        "accepted",
        "unacknowledged",
        "unacknowledged-dirty",
        "unchanged",
        "refused",
        "confirmation-required",
        "assessment-held",
        "dirty",
        "concurrent",
        "unchanged-concurrent",
        "reformatted",
      ] as const
    ).flatMap((ending) =>
      (["agent-writer", "filesystem-writer"] as const).map((writer) => ({ ending, writer })),
    ),
  )(
    "preserves source and $writer ownership when restore is $ending",
    async ({ ending, writer }) => {
      const root = await mkdtemp(join(tmpdir(), "karst-restore-"));
      await mkdir(join(root, "src"));
      const sourcePath = join(root, "src/value.ts");
      const latestBytes = new TextEncoder().encode("export const value = 9;\n");
      const targetBytes = new TextEncoder().encode("export const value = 1;\n");
      const asset = Uint8Array.of(0, 255, 14);
      const savedBytes =
        ending === "unacknowledged-dirty"
          ? new TextEncoder().encode("unsaved human work")
          : latestBytes;
      const accepts = ending === "accepted" || ending === "unacknowledged";
      await writeFile(sourcePath, savedBytes);
      const source = {
        revision: 1,
        files: [{ path: "src/value.ts", kind: "module", bytes: targetBytes }],
      };
      // The restore names its source with the latest dependency files (none here); an unchanged
      // restore's latest records that same source.
      const unchanged = ending === "unchanged" || ending === "unchanged-concurrent";
      const restoredManifest = (
        await buildCanonicalProjectSource({ ...source, dependencies: [] } as never)
      ).manifest.manifestId;
      const current = {
        ...acceptedFixture(),
        sourceManifestId: unchanged ? restoredManifest : "latest-source",
        projectAssetManifestId: "latest-assets",
      } as unknown as AcceptedProjectRevisionV3;
      const target = {
        ...current,
        acceptedRevisionId: `apr2_b3:${"5".repeat(32)}`,
        acceptedRecordId: `aprr3_b3:${"6".repeat(32)}`,
        sourceManifestId: restoredManifest,
        projectAssetManifestId: "old-assets",
        head: { ...current.head, seq: 0 },
      } as unknown as AcceptedProjectRevisionV3;
      const successor = {
        ...target,
        acceptedRevisionId: `apr2_b3:${"b".repeat(32)}`,
        acceptedRecordId: `aprr3_b3:${"c".repeat(32)}`,
        head: { ...current.head, seq: 2 },
      } as AcceptedProjectRevisionV3;
      const contentHash = await sourceContentHash(latestBytes);
      const workspace = {
        attachmentId: "project-source",
        bindingIncarnation: 1,
        generation: 1,
        contentId: savedWorkspaceContentIdV2([{ canonicalPath: "src/value.ts", contentHash }], []),
      };
      const status = {
        ...statusFixture(current),
        workspace,
        acknowledgement: { head: current.head, workspace },
      } as NativeWorkspaceBindingStatusV2;
      const transport = bindingFixture(status);
      vi.mocked(transport.binding.querySynchronization).mockResolvedValue({
        outcome: "synchronized",
        status,
      } as never);
      nativeTransport.create.mockReturnValue(transport.binding);
      const assets = { revision: 1, assets: [{ path: "public/binary.bin", bytes: asset }] };
      const loaded = {
        kind: "loaded",
        value: unchanged ? current : target,
        material: { normalized: NO_COLLECTIONS, source, assets },
        work: {},
      };
      const candidate = {
        occurrence: ending === "reformatted" ? current : target,
        ...(ending === "confirmation-required"
          ? {
              gate: {
                kind: "confirmation-required",
                assessment: { assessmentId: `aa2_b3:${"f".repeat(32)}`, reasons: ["auth-effect"] },
              },
            }
          : {}),
      };
      const assess = vi.fn(async () =>
        ending === "assessment-held"
          ? {
              kind: "held" as const,
              stage: "projection" as const,
              diagnostics: [
                {
                  code: "KST_TEST_UNKNOWN",
                  fault: "system" as const,
                  message: "projection unavailable",
                },
              ],
            }
          : {
              kind: ending === "refused" || ending === "confirmation-required" ? ending : "ready",
              candidate,
            },
      );
      const commit = vi.fn(async () => ({
        kind: "accepted",
        accepted: successor,
      }));
      const history = {
        accepted: () => current,
        deliveryStatus: () => ({ kind: "none" }),
        loadAcceptedRevision: vi.fn(async () => ({
          kind: "loaded",
          value: current,
          material: {
            normalized: NO_COLLECTIONS,
            source: {
              revision: 1,
              files: [{ path: "src/value.ts", kind: "module", bytes: latestBytes }],
            },
            assets: { revision: 1, assets: [] },
          },
        })),
      } as unknown as NativeAcceptedProjectHistory;
      const stores = {
        lease: {
          attachmentId: "project-source",
          bindingIncarnation: 1,
          roots: [{ realPath: root, projectPathPrefix: "" }],
          token: "test",
          nextGeneration: () => 2,
          release: async () => undefined,
        },
        acknowledgements: {},
        blobs: {},
        snapshotter: {
          captureSavedRevision: async () => ({
            outcome: {
              kind: "captured",
              revision: {
                ref: workspace,
                sources: [{ canonicalPath: "src/value.ts", bytes: savedBytes }],
                assets: [],
              },
            },
            work: {},
          }),
          verifyCurrent: async () => {
            if (ending === "concurrent" || ending === "unchanged-concurrent")
              await writeFile(sourcePath, "new human save");
            return {
              outcome: {
                kind:
                  ending === "concurrent" || ending === "unchanged-concurrent"
                    ? "changed"
                    : "current",
              },
            };
          },
        },
        close: async () => undefined,
      } as unknown as ProjectSourceStores;
      const onAccepted = vi.fn(async () => {
        await writeFile(sourcePath, targetBytes);
        return successfulDelivery(successor);
      });
      const coordinator = await startProjectWorkspaceCoordinator({
        project: { root } as ValidatedProjectRoot,
        stores,
        host: {
          acceptedSnapshot: () => ({ accepted: current }),
          authoring: { assess, commit },
        } as unknown as ProjectAuthoringHostV2,
        history,
        derivationContext: async () =>
          ({ admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1 }) as never,
        onAccepted,
      });
      try {
        if (writer === "agent-writer") await coordinator.enterAgentWriter(async () => undefined);
        else await coordinator.enterFilesystemWriter();
        vi.mocked(transport.binding.resume).mockClear();
        if (ending === "dirty")
          vi.mocked(transport.binding.querySynchronization).mockResolvedValue({
            outcome: "held",
            status,
          } as never);
        if (ending.startsWith("unacknowledged"))
          vi.mocked(transport.binding.querySynchronization).mockResolvedValue({
            outcome: "not-synchronized",
            status,
          } as never);
        const operation = coordinator.restoreAccepted(loaded as never, current);
        if (accepts || ending === "unchanged") {
          await expect(operation).resolves.toMatchObject({
            acceptedRecordId: accepts ? successor.acceptedRecordId : current.acceptedRecordId,
            delivery: {
              sourceSynchronization: { kind: "synchronized" },
              application: { kind: accepts ? "inactive" : "unknown" },
              servedPromotion: { kind: accepts ? "none" : "unknown" },
            },
          });
        } else
          await expect(operation).rejects.toMatchObject(
            ending === "assessment-held"
              ? {
                  code: "KST_HISTORY_STATE_CONFLICT",
                  message: expect.stringContaining(
                    "projection: KST_TEST_UNKNOWN: projection unavailable",
                  ),
                }
              : { code: "KST_HISTORY_STATE_CONFLICT" },
          );
        expect(coordinator.mode).toBe(writer);
        if (writer === "agent-writer") expect(transport.binding.resume).not.toHaveBeenCalled();
        else expect(transport.binding.resume).toHaveBeenCalledWith(undefined, false);
        expect(transport.binding.installAccepted).not.toHaveBeenCalled();
        expect(transport.binding.confirm).not.toHaveBeenCalled();
        expect(commit).toHaveBeenCalledTimes(accepts ? 1 : 0);
        expect(onAccepted).toHaveBeenCalledTimes(accepts ? 1 : 0);
        if (accepts)
          expect(assess).toHaveBeenCalledWith(
            expect.objectContaining({
              kind: "project-restore",
              source: { ...source, dependencies: [] },
              assets,
            }),
            expect.any(AbortSignal),
          );
        expect(await readFile(sourcePath, "utf8")).toBe(
          accepts
            ? new TextDecoder().decode(targetBytes)
            : ending === "concurrent" || ending === "unchanged-concurrent"
              ? "new human save"
              : new TextDecoder().decode(savedBytes),
        );
      } finally {
        await coordinator.close();
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it("holds restore for exact consent without writing files, then commits the same target", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-restore-confirmation-"));
    await mkdir(join(root, "src"));
    const sourcePath = join(root, "src/value.ts");
    const latestBytes = new TextEncoder().encode("export const value = 9;\n");
    const targetBytes = new TextEncoder().encode("export const value = 1;\n");
    await writeFile(sourcePath, latestBytes);
    const source = {
      revision: 1,
      files: [{ path: "src/value.ts", kind: "module", bytes: targetBytes }],
    };
    const restoredManifest = (
      await buildCanonicalProjectSource({ ...source, dependencies: [] } as never)
    ).manifest.manifestId;
    const current = {
      ...acceptedFixture(),
      sourceManifestId: "latest-source",
      projectAssetManifestId: "latest-assets",
    } as unknown as AcceptedProjectRevisionV3;
    const target = {
      ...current,
      acceptedRevisionId: `apr2_b3:${"5".repeat(32)}`,
      acceptedRecordId: `aprr3_b3:${"6".repeat(32)}`,
      sourceManifestId: restoredManifest,
      projectAssetManifestId: "old-assets",
    } as unknown as AcceptedProjectRevisionV3;
    const successor = {
      ...target,
      acceptedRevisionId: `apr2_b3:${"b".repeat(32)}`,
      acceptedRecordId: `aprr3_b3:${"c".repeat(32)}`,
    } as AcceptedProjectRevisionV3;
    const contentHash = await sourceContentHash(latestBytes);
    const workspace = {
      attachmentId: "project-source",
      bindingIncarnation: 1,
      generation: 1,
      contentId: savedWorkspaceContentIdV2([{ canonicalPath: "src/value.ts", contentHash }], []),
    };
    const status = {
      ...statusFixture(current),
      workspace,
      acknowledgement: { head: current.head, workspace },
    } as NativeWorkspaceBindingStatusV2;
    const transport = bindingFixture(status);
    vi.mocked(transport.binding.querySynchronization).mockResolvedValue({
      outcome: "synchronized",
      status,
    } as never);
    nativeTransport.create.mockReturnValue(transport.binding);
    const assets = { revision: 1, assets: [] };
    const loaded = {
      kind: "loaded",
      value: target,
      material: { normalized: NO_COLLECTIONS, source, assets },
      work: {},
    };
    const assessmentId = `aa2_b3:${"a".repeat(32)}` as const;
    const reasons = ["auth-effect", "visibility-widening"];
    const candidate = {
      occurrence: target,
      gate: { kind: "confirmation-required", assessment: { assessmentId, reasons } },
    };
    const assess = vi.fn(async () => ({ kind: "confirmation-required", candidate }));
    const commit = vi.fn(async () => ({
      kind: "accepted",
      accepted: successor,
    }));
    const history = {
      accepted: () => current,
      deliveryStatus: () => ({ kind: "none" }),
      loadAcceptedRevision: vi.fn(async () => ({
        kind: "loaded",
        value: current,
        material: {
          normalized: NO_COLLECTIONS,
          source: {
            revision: 1,
            files: [{ path: "src/value.ts", kind: "module", bytes: latestBytes }],
          },
          assets,
        },
      })),
    } as unknown as NativeAcceptedProjectHistory;
    const stores = {
      lease: {
        attachmentId: "project-source",
        bindingIncarnation: 1,
        roots: [{ realPath: root, projectPathPrefix: "" }],
        token: "test",
        nextGeneration: () => 2,
        release: async () => undefined,
      },
      acknowledgements: {},
      blobs: {},
      snapshotter: {
        captureSavedRevision: async () => ({
          outcome: {
            kind: "captured",
            revision: {
              ref: workspace,
              sources: [{ canonicalPath: "src/value.ts", bytes: latestBytes }],
              assets: [],
            },
          },
          work: {},
        }),
        verifyCurrent: async () => ({ outcome: { kind: "current" } }),
      },
      close: async () => undefined,
    } as unknown as ProjectSourceStores;
    const onAccepted = vi.fn(async () => {
      await writeFile(sourcePath, targetBytes);
      return successfulDelivery(successor);
    });
    const coordinator = await startProjectWorkspaceCoordinator({
      project: { root } as ValidatedProjectRoot,
      stores,
      host: {
        acceptedSnapshot: () => ({ accepted: current }),
        authoring: { assess, commit },
      } as unknown as ProjectAuthoringHostV2,
      history,
      derivationContext: async () =>
        ({ admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1 }) as never,
      onAccepted,
    });
    try {
      await coordinator.enterAgentWriter(async () => undefined);
      const annotation = {
        operationId: "restore-1",
        origin: "restore",
        metadata: { milestoneId: null },
        restoreProvenance: {
          kind: "revision",
          operationId: "restore-1",
          target: {
            acceptedRevisionId: target.acceptedRevisionId,
            acceptedRecordId: target.acceptedRecordId,
          },
          targetTitle: "Old",
        },
      } as const;
      await expect(
        coordinator.restoreAccepted(loaded as never, current, annotation),
      ).resolves.toEqual({
        kind: "confirmation-required",
        confirmation: { assessmentId, reasons },
      });
      await expect(
        coordinator.restoreAccepted(loaded as never, current, {
          ...annotation,
          confirmation: { assessmentId, reasons: ["auth-effect"] },
        }),
      ).resolves.toEqual({
        kind: "confirmation-required",
        confirmation: { assessmentId, reasons },
        rejectedConfirmation: true,
      });
      expect(commit).not.toHaveBeenCalled();
      expect(onAccepted).not.toHaveBeenCalled();
      expect(await readFile(sourcePath, "utf8")).toBe(new TextDecoder().decode(latestBytes));
      await expect(
        coordinator.restoreAccepted(loaded as never, current, {
          ...annotation,
          confirmation: { assessmentId, reasons },
        }),
      ).resolves.toMatchObject({
        acceptedRevisionId: successor.acceptedRevisionId,
        acceptedRecordId: successor.acceptedRecordId,
        delivery: {
          sourceSynchronization: { kind: "synchronized" },
          application: { kind: "inactive" },
          servedPromotion: { kind: "none" },
        },
      });
      expect(commit).toHaveBeenCalledWith(
        candidate,
        {
          assessmentId,
          confirmationId: expect.any(String),
        },
        expect.any(AbortSignal),
        "restore",
      );
      expect(onAccepted).toHaveBeenCalledTimes(1);
      expect(await readFile(sourcePath, "utf8")).toBe(new TextDecoder().decode(targetBytes));
    } finally {
      await coordinator.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("retries only the current pending restore while the agent writer remains paused", async () => {
    const accepted = acceptedFixture();
    const workspace = {
      attachmentId: "project-source",
      bindingIncarnation: 1,
      generation: 1,
      contentId: "saved-content",
    };
    const status = {
      ...statusFixture(accepted),
      workspace,
      acknowledgement: { head: accepted.head, workspace },
    } as NativeWorkspaceBindingStatusV2;
    const transport = bindingFixture(status);
    vi.mocked(transport.binding.querySynchronization).mockResolvedValue({
      outcome: "synchronized",
      status,
    } as never);
    nativeTransport.create.mockReturnValue(transport.binding);
    let current = accepted;
    let pending = true;
    const history = {
      accepted: () => current,
      deliveryStatus: () =>
        pending
          ? { kind: "pending" as const, accepted: current }
          : { kind: "complete" as const, accepted: current },
    } as unknown as NativeAcceptedProjectHistory;
    const stores = {
      lease: {
        attachmentId: "project-source",
        bindingIncarnation: 1,
        roots: [],
        token: "test",
        nextGeneration: () => 2,
        release: async () => undefined,
      },
      acknowledgements: {},
      blobs: {},
      snapshotter: {},
      close: async () => undefined,
    } as unknown as ProjectSourceStores;
    const onAccepted = vi.fn(async (selected: AcceptedProjectRevisionV3) => {
      pending = false;
      return successfulDelivery(selected);
    });
    const coordinator = await startProjectWorkspaceCoordinator({
      project: { root: "/paused-binding-test" } as ValidatedProjectRoot,
      stores,
      host: {} as ProjectAuthoringHostV2,
      history,
      derivationContext: async () => {
        throw new Error("unused derivation context");
      },
      onAccepted,
    });
    try {
      await coordinator.enterAgentWriter(async () => undefined);
      await coordinator.setHistoricalMode(true);
      expect(await coordinator.retryRestoreDelivery(accepted)).toEqual({
        sourceSynchronization: { kind: "unknown" },
        application: { kind: "unknown" },
        servedPromotion: { kind: "unknown" },
      });
      expect(onAccepted).not.toHaveBeenCalled();
      await coordinator.setHistoricalMode(false);
      expect(await coordinator.retryRestoreDelivery(accepted)).toEqual({
        sourceSynchronization: { kind: "synchronized" },
        application: { kind: "inactive" },
        servedPromotion: { kind: "none" },
      });
      expect(onAccepted).toHaveBeenCalledExactlyOnceWith(accepted);
      expect(coordinator.mode).toBe("agent-writer");
      expect(transport.binding.resume).not.toHaveBeenCalled();
      expect(await coordinator.retryRestoreDelivery(accepted)).toMatchObject({
        sourceSynchronization: { kind: "unknown" },
      });
      current = {
        ...accepted,
        acceptedRevisionId: `apr2_b3:${"8".repeat(32)}`,
      } as AcceptedProjectRevisionV3;
      pending = true;
      expect(await coordinator.retryRestoreDelivery(accepted)).toMatchObject({
        sourceSynchronization: { kind: "unknown" },
      });
      expect(onAccepted).toHaveBeenCalledTimes(1);
    } finally {
      await coordinator.close();
    }
  });

  it("reschedules the exact accepted head when history recovery makes delivery pending again", async () => {
    const accepted = acceptedFixture();
    const status = statusFixture(accepted);
    const transport = bindingFixture(status);
    nativeTransport.create.mockReturnValue(transport.binding);

    let readiness: "pending" | "complete" = "complete";
    const history = Object.freeze({
      accepted: () => accepted,
      deliveryStatus: () => Object.freeze({ kind: readiness, accepted }),
      async recover() {
        readiness = "pending";
        return Object.freeze({ kind: "recovered" as const, accepted, work: Object.freeze({}) });
      },
      async completeDelivery(input: {
        readonly acceptedRevisionId: string;
        readonly acceptedRecordId: string;
        readonly deliveryIntentId: string;
      }) {
        if (
          input.acceptedRevisionId !== accepted.acceptedRevisionId ||
          input.acceptedRecordId !== accepted.acceptedRecordId ||
          input.deliveryIntentId !== accepted.deliveryIntentId
        )
          return false;
        readiness = "complete";
        return true;
      },
      loadAcceptedRevision: vi.fn(),
    }) as unknown as NativeAcceptedProjectHistory;
    const entered = [deferred(), deferred()];
    const release = [deferred(), deferred()];
    const onAccepted = vi.fn(async (selected: AcceptedProjectRevisionV3) => {
      const index = onAccepted.mock.calls.length - 1;
      entered[index]!.resolve();
      await release[index]!.promise;
      if (
        selected.deliveryIntentId === undefined ||
        !(await history.completeDelivery({
          acceptedRevisionId: selected.acceptedRevisionId,
          acceptedRecordId: selected.acceptedRecordId,
          deliveryIntentId: selected.deliveryIntentId,
        }))
      )
        throw new Error("test delivery did not complete the exact accepted head");
      return successfulDelivery(selected);
    });
    const stores = Object.freeze({
      lease: Object.freeze({
        attachmentId: "project-source",
        bindingIncarnation: 1,
        roots: Object.freeze([]),
        token: "paused-binding-test",
        nextGeneration: () => 1,
        release: async () => undefined,
      }),
      acknowledgements: Object.freeze({}),
      blobs: Object.freeze({}),
      snapshotter: Object.freeze({}),
      close: async () => undefined,
    }) as unknown as ProjectSourceStores;
    const coordinator = await startProjectWorkspaceCoordinator({
      project: Object.freeze({ root: "/paused-binding-test" }) as ValidatedProjectRoot,
      stores,
      host: Object.freeze({}) as ProjectAuthoringHostV2,
      history,
      derivationContext: async () => {
        throw new Error("unused derivation context");
      },
      onAccepted,
    });

    try {
      await coordinator.enterFilesystemWriter();
      transport.emit();
      await Promise.resolve();
      expect(onAccepted).not.toHaveBeenCalled();

      await history.recover();
      transport.emit();
      transport.emit();
      await entered[0]!.promise;
      transport.emit();
      expect(onAccepted).toHaveBeenCalledTimes(1);
      expect(onAccepted).toHaveBeenLastCalledWith(accepted);
      release[0]!.resolve();
      await vi.waitFor(() => expect(history.deliveryStatus().kind).toBe("complete"));

      transport.emit();
      await Promise.resolve();
      expect(onAccepted).toHaveBeenCalledTimes(1);

      await history.recover();
      transport.emit();
      await entered[1]!.promise;
      expect(onAccepted).toHaveBeenCalledTimes(2);
      release[1]!.resolve();
      await vi.waitFor(() => expect(history.deliveryStatus().kind).toBe("complete"));
    } finally {
      release.forEach((pending) => pending.resolve());
      await coordinator.close();
    }
  });

  it("redelivers at once when a view toggle returns to latest, and re-arms after a held explicit retry", async () => {
    vi.useFakeTimers();
    const accepted = acceptedFixture();
    const transport = bindingFixture(statusFixture(accepted));
    nativeTransport.create.mockReturnValue(transport.binding);
    let readiness: "pending" | "complete" = "pending";
    const history = Object.freeze({
      accepted: () => accepted,
      deliveryStatus: () => Object.freeze({ kind: readiness, accepted }),
    }) as unknown as NativeAcceptedProjectHistory;
    // Every delivery settles held; the fifth completes history's record.
    const onAccepted = vi.fn(async (selected: AcceptedProjectRevisionV3) => {
      if (onAccepted.mock.calls.length === 5) readiness = "complete";
      return { ...successfulDelivery(selected), application: { kind: "held" } } as never;
    });
    const coordinator = await startProjectWorkspaceCoordinator({
      project: Object.freeze({ root: "/paused-binding-test" }) as ValidatedProjectRoot,
      stores: Object.freeze({
        lease: {},
        acknowledgements: {},
        blobs: {},
        snapshotter: {},
        close: async () => undefined,
      }) as unknown as ProjectSourceStores,
      host: Object.freeze({}) as ProjectAuthoringHostV2,
      history,
      derivationContext: async () => {
        throw new Error("unused derivation context");
      },
      onAccepted,
    });
    try {
      await coordinator.enterFilesystemWriter();
      await vi.advanceTimersByTimeAsync(0);
      expect(onAccepted).toHaveBeenCalledTimes(1);
      // A latest-to-latest view toggle cancels the armed retry; returning resumes it.
      await coordinator.setHistoricalMode(true);
      await coordinator.setHistoricalMode(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(onAccepted).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(onAccepted).toHaveBeenCalledTimes(3);
      // An explicit retry replaces the 10 s retry; settling held, it arms the base backoff again.
      await coordinator.retryRestoreDelivery(accepted);
      expect(onAccepted).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(onAccepted).toHaveBeenCalledTimes(5);
    } finally {
      await coordinator.close();
    }
  });

  it("keeps KST_SOURCE_INSTALL_HELD in status but reports it only when it is a real hold", async () => {
    const accepted = acceptedFixture();
    const saved = {
      attachmentId: "project-source",
      bindingIncarnation: 2,
      generation: 2,
      contentId: "saved-while-stopped",
    };
    const acknowledged = { ...saved, bindingIncarnation: 1, contentId: "acknowledged" };
    const hold = Object.freeze({
      code: "KST_SOURCE_INSTALL_HELD",
      fault: "user" as const,
      message: "accepted source and asset installation did not reach an exact acknowledgement",
      repair: Object.freeze({
        id: "apply-source-plan-manually",
        params: Object.freeze({
          component: "project-source-installation",
          path: "src/App.css",
          reason: "new-plan-required",
        }),
      }),
    });
    // Restart: the accepted head is acknowledged, and the folder holds a save made since.
    const newerSave = {
      ...statusFixture(accepted),
      phase: "paused" as const,
      workspace: saved,
      acknowledgement: {
        attachmentId: "project-source",
        head: accepted.head,
        workspace: acknowledged,
      },
      diagnostics: Object.freeze([hold]),
    } as unknown as NativeWorkspaceBindingStatusV2;
    // The head was never acknowledged: its content is not in the folder, and no save will fix that.
    const realHold = {
      ...newerSave,
      acknowledgement: {
        attachmentId: "project-source",
        head: { ...accepted.head, seq: 0 },
        workspace: acknowledged,
      },
    } as unknown as NativeWorkspaceBindingStatusV2;
    const transport = bindingFixture(newerSave);
    nativeTransport.create.mockReturnValue(transport.binding);
    const events: ProjectActivityEventV1[] = [];
    const coordinator = await startProjectWorkspaceCoordinator({
      project: Object.freeze({ root: "/paused-binding-test" }) as ValidatedProjectRoot,
      stores: Object.freeze({
        lease: Object.freeze({ attachmentId: "project-source", bindingIncarnation: 2 }),
        acknowledgements: Object.freeze({}),
        blobs: Object.freeze({}),
        snapshotter: Object.freeze({}),
        close: async () => undefined,
      }) as unknown as ProjectSourceStores,
      host: Object.freeze({}) as ProjectAuthoringHostV2,
      history: Object.freeze({
        accepted: () => accepted,
        deliveryStatus: () => Object.freeze({ kind: "none" as const }),
      }) as unknown as NativeAcceptedProjectHistory,
      derivationContext: async () => {
        throw new Error("unused derivation context");
      },
      emit: (event) => {
        events.push(event);
      },
    });
    try {
      transport.emit(newerSave);
      expect(events).toEqual([]);
      // `karst inspect` and the model still read the row.
      expect(coordinator.diagnostics).toEqual([hold]);

      transport.emit(realHold);
      expect(events).toEqual([
        {
          kind: "workspace-status",
          phase: "paused",
          diagnostics: [
            { code: "KST_SOURCE_INSTALL_HELD", message: hold.message, repair: hold.repair },
          ],
        },
      ]);
    } finally {
      await coordinator.close();
    }
  });

  it("reports workspace problems, recovery and confirmations as activity", async () => {
    const accepted = acceptedFixture();
    const healthy = statusFixture(accepted);
    const assessmentId = `aa2_b3:${"a".repeat(32)}` as const;
    const awaiting = Object.freeze({
      ...healthy,
      phase: "awaiting-confirmation" as const,
      confirmation: Object.freeze({ assessmentId }),
    });
    const invalid = Object.freeze({
      ...healthy,
      phase: "held" as const,
      diagnostics: Object.freeze([
        Object.freeze({
          code: "KST_TEST_WORKSPACE_INVALID",
          fault: "user" as const,
          message: "saved workspace is invalid",
        }),
      ]),
    });
    const settled = Object.freeze({
      ...healthy,
      accepted: Object.freeze({
        ...healthy.accepted!,
        acceptedRecordId: `aprr3_b3:${"9".repeat(32)}`,
      }),
    });
    const transport = bindingFixture(healthy, healthy, settled);
    nativeTransport.create.mockReturnValue(transport.binding);
    const history = Object.freeze({
      accepted: () => accepted,
      deliveryStatus: () => Object.freeze({ kind: "none" as const }),
    }) as unknown as NativeAcceptedProjectHistory;
    const stores = Object.freeze({
      lease: Object.freeze({
        attachmentId: "project-source",
        bindingIncarnation: 1,
        roots: Object.freeze([]),
        token: "paused-binding-test",
        nextGeneration: () => 1,
        release: async () => undefined,
      }),
      acknowledgements: Object.freeze({}),
      blobs: Object.freeze({}),
      snapshotter: Object.freeze({}),
      close: async () => undefined,
    }) as unknown as ProjectSourceStores;
    const events: ProjectActivityEventV1[] = [];
    const coordinator = await startProjectWorkspaceCoordinator({
      project: Object.freeze({ root: "/paused-binding-test" }) as ValidatedProjectRoot,
      stores,
      host: Object.freeze({}) as ProjectAuthoringHostV2,
      history,
      derivationContext: async () => {
        throw new Error("unused derivation context");
      },
      emit: (event) => {
        events.push(event);
      },
    });

    try {
      // A healthy workspace at startup is not news.
      transport.emit(healthy);
      expect(events).toEqual([]);

      // Before the first accepted project the binding's own bootstrap hold is not a broken save.
      transport.emit(Object.freeze({ ...invalid, accepted: null }));
      expect(events).toEqual([]);

      // BUG-025: the restart priming capture reaches the readiness gate by construction.
      const notReady = Object.freeze([new ProjectAuthoringNotReadyError()]);
      transport.emit(Object.freeze({ ...invalid, diagnostics: notReady }));
      transport.emit(
        Object.freeze({ ...invalid, phase: "paused" as const, diagnostics: notReady }),
      );
      expect(events).toEqual([]);
      expect(coordinator.diagnostics).toEqual([]);
      transport.emit(healthy);
      expect(events).toEqual([]);

      transport.emit(invalid);
      transport.emit(invalid);
      expect(events).toEqual([
        {
          kind: "workspace-status",
          phase: "held",
          diagnostics: [
            { code: "KST_TEST_WORKSPACE_INVALID", message: "saved workspace is invalid" },
          ],
        },
      ]);

      // Recovery is reported, because a reported problem is outstanding.
      transport.emit(healthy);
      expect(events.at(-1)).toEqual({
        kind: "workspace-status",
        phase: "synchronized",
        diagnostics: [],
      });

      transport.emit(awaiting);
      expect(events.at(-1)).toEqual({
        kind: "confirmation-required",
        source: "workspace",
        operationId: assessmentId,
      });

      await coordinator.confirm({ assessmentId, confirmationId: "workspace-confirmation-v1" });
      expect(events.at(-1)).toEqual({
        kind: "confirmation-resolved",
        source: "workspace",
        operationId: assessmentId,
        resolution: "confirmed",
      });
      expect(events.filter((event) => event.kind === "workspace-status")).toHaveLength(2);
      expect(events).toHaveLength(4);
    } finally {
      await coordinator.close();
    }
  });

  it("refreshes the binding after a permanent refusal, and delivers the revision whose status it then observes", async () => {
    vi.useFakeTimers();
    const accepted = acceptedFixture();
    const newer: AcceptedProjectRevisionV3 = Object.freeze({
      ...accepted,
      acceptedRevisionId: `apr2_b3:${"5".repeat(32)}`,
      acceptedRecordId: `aprr3_b3:${"6".repeat(32)}`,
      deliveryIntentId: `pdi4_b3:${"7".repeat(32)}`,
      head: Object.freeze({ ...accepted.head, seq: 2 }),
    }) as AcceptedProjectRevisionV3;
    let pending = accepted;
    const status = statusFixture(accepted);
    const transport = bindingFixture(status);
    nativeTransport.create.mockReturnValue(transport.binding);
    const history = Object.freeze({
      accepted: () => pending,
      deliveryStatus: () => Object.freeze({ kind: "pending" as const, accepted: pending }),
      permitPermanentDeliverySupersession: vi.fn(async () => true),
    }) as unknown as NativeAcceptedProjectHistory;
    const permanentRefusal: FinalAuthoringDeliveryV1 = Object.freeze({
      sourceSynchronization: Object.freeze({
        kind: "synchronized" as const,
        acceptedHead: accepted.head,
      }),
      application: Object.freeze({
        kind: "held" as const,
        acceptedHead: accepted.head,
        diagnostics: [
          Object.freeze({
            code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
            fault: "system" as const,
            message: "deterministic child refusal",
            candidateDisposition: "permanent" as const,
          }),
        ] as const,
      }),
      servedPromotion: Object.freeze({ kind: "none" as const }),
    });
    // The older revision is refused for good; the newer one is held with no disposition.
    const onAccepted = vi.fn(async (revision: AcceptedProjectRevisionV3) =>
      revision === accepted
        ? permanentRefusal
        : Object.freeze({
            ...permanentRefusal,
            application: Object.freeze({
              kind: "held" as const,
              acceptedHead: newer.head,
              diagnostics: [
                Object.freeze({
                  code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
                  fault: "system" as const,
                  message: "transient child refusal",
                }),
              ] as const,
            }),
          }),
    );
    const stores = Object.freeze({
      lease: Object.freeze({
        attachmentId: "project-source",
        bindingIncarnation: 1,
        roots: Object.freeze([]),
        token: "paused-binding-test",
        nextGeneration: () => 1,
        release: async () => undefined,
      }),
      acknowledgements: Object.freeze({}),
      blobs: Object.freeze({}),
      snapshotter: Object.freeze({}),
      close: async () => undefined,
    }) as unknown as ProjectSourceStores;
    const coordinator = await startProjectWorkspaceCoordinator({
      project: Object.freeze({ root: "/paused-binding-test" }) as ValidatedProjectRoot,
      stores,
      host: Object.freeze({}) as ProjectAuthoringHostV2,
      history,
      derivationContext: async () => {
        throw new Error("unused derivation context");
      },
      onAccepted,
    });

    try {
      await coordinator.enterFilesystemWriter();
      await vi.advanceTimersByTimeAsync(0);
      expect(onAccepted).toHaveBeenCalledTimes(1);
      expect(history.permitPermanentDeliverySupersession).toHaveBeenCalledWith({
        acceptedRevisionId: accepted.acceptedRevisionId,
        acceptedRecordId: accepted.acceptedRecordId,
        deliveryIntentId: accepted.deliveryIntentId,
      });
      expect(transport.binding.refresh).toHaveBeenCalledTimes(1);

      // A newer accepted revision becomes pending; it is delivered once the binding observes it.
      pending = newer;
      await coordinator.refresh();
      expect(onAccepted).toHaveBeenCalledTimes(1);
      transport.emit(statusFixture(newer));
      await vi.advanceTimersByTimeAsync(0);
      expect(onAccepted).toHaveBeenCalledTimes(2);
      expect(onAccepted).toHaveBeenLastCalledWith(newer);
      // The armed retry re-observes the binding's current status.
      await vi.advanceTimersByTimeAsync(5_000);
      expect(onAccepted).toHaveBeenCalledTimes(3);
      expect(history.permitPermanentDeliverySupersession).toHaveBeenCalledTimes(1);
    } finally {
      await coordinator.close();
    }
  });
});
