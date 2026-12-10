import { sourceContentHash } from "@karst/nf-transform";
import { describe, expect, test, vi } from "vitest";
import {
  createProjectAuthoring,
  bindProjectAuthoringSessionFifo,
  disposeProjectAuthoringAttemptsV1,
  projectAuthoringInformationalDiagnosticsV1,
} from "../src/project-authoring.js";
import {
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import type {
  ResolvedDerivationContextV1,
  AcceptedProjectRevisionV3,
  ProjectSnapshotV3,
} from "../src/project-revision-values.js";
import type {
  NativeAcceptedProjectHistory,
  AcceptedProjectHistoryWorkReport,
} from "../src/accepted-project-history/history.js";
import type {
  PreparationAttempt,
  ProjectRevisionPreparerCompositionV1,
  RecoveryAttempt,
  RecoveryOutcome,
} from "../src/project-revision-preparer-join.js";

const E = new TextEncoder();
const HISTORY_WORK = Object.freeze({
  sourceBlobsRead: 0,
  sourceBlobsHashed: 0,
  sourceBlobsWritten: 0,
  sourceManifestNodesRead: 0,
  sourceManifestNodesWritten: 0,
  assetBlobsRead: 0,
  assetBlobsWritten: 0,
  assetManifestNodesRead: 0,
  assetManifestNodesWritten: 0,
  normalizedTreeNodesRead: 0,
  normalizedTreeNodesWritten: 0,
  nodesRead: 0,
  nodesReused: 0,
  nodesWritten: 0,
  bytesRead: 0,
  bytesWritten: 0,
  styleObjectsRead: 0,
  styleObjectsWritten: 0,
  analysisPagesRead: 0,
  analysisPagesReused: 0,
  analysisPagesWritten: 0,
} satisfies AcceptedProjectHistoryWorkReport);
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
          name: `${kind}-t3c`,
          version: `v${seed + offset}`,
          bytes: E.encode(`${kind}:${seed + offset}`),
        },
      ],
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

function harness(
  outcome: RecoveryOutcome = { kind: "cancelled" },
  preparationAttempt?: PreparationAttempt,
) {
  const derivationContext = context(1);
  // Only history-owned fields consumed by the coordinator are supplied here;
  // the real recovery pipeline has its own history/material contract witnesses.
  const accepted = {
    acceptedRevisionId: `apr2_b3:${"1".repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${"2".repeat(32)}`,
    head: {
      sessionId: "recovery",
      walEpoch: "epoch",
      seq: 1,
      projectId: `npr2_b3:${"3".repeat(32)}`,
    },
    derivationAuthority: { kind: "derivation-context", derivationContextId: derivationContext.id },
    admissionConfiguration: derivationContext.admissionConfiguration,
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
  } as unknown as AcceptedProjectRevisionV3;
  const snapshot: ProjectSnapshotV3 = {
    revision: 3,
    accepted: {
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
    },
    head: accepted.head,
    derivationContextId: derivationContext.id,
  };
  const preparationWork = Object.freeze({ mode: "cold", coldReason: "accepted-facts-missing" });
  const recover = vi.fn(async (): Promise<RecoveryAttempt> => ({
    outcome,
    work: preparationWork as RecoveryAttempt["work"],
  }));
  const prepare = vi.fn(async () => {
    if (preparationAttempt === undefined) {
      throw new Error("ordinary preparation must not run during explicit recovery");
    }
    return preparationAttempt;
  });
  const loadNativeAcceptedBasis = vi.fn(async () => ({
    kind: "held",
    diagnostics: [
      { code: "KST_AUTHORING_COORDINATION_FAILED", message: "unavailable native basis" },
    ],
    work: HISTORY_WORK,
  }));
  let defaultMilestoneId: string | null = "ms1_first";
  const readDefaultMilestoneId = vi.fn(async () => defaultMilestoneId);
  const projectOccurrence = vi.fn(() => {
    throw new Error("unchanged assessment must not project an occurrence");
  });
  const history = {
    accepted: () => accepted,
    loadNativeAcceptedBasis,
    readDefaultMilestoneId,
    projectOccurrence,
  } as unknown as NativeAcceptedProjectHistory;
  const gateAssess = vi.fn(() => {
    throw new Error("unchanged assessment must not invoke the gate");
  });
  const coordinator = createProjectAuthoring({
    history,
    preparation: {
      preparer: { prepare, recover },
      holdAnalysisSnapshot: () => () => undefined,
    } as unknown as ProjectRevisionPreparerCompositionV1,
    policy: {
      revision: 1,
      gateRuleEpoch: "recovery",
      policyContextId: `b3:${"5".repeat(32)}`,
      evaluate: () => {
        throw new Error("recovery must not run admission policy");
      },
    },
    gate: { assess: gateAssess } as never,
  });
  return {
    coordinator,
    accepted,
    snapshot,
    derivationContext,
    preparationWork,
    recover,
    prepare,
    loadNativeAcceptedBasis,
    readDefaultMilestoneId,
    setDefaultMilestoneId: (id: string | null) => {
      defaultMilestoneId = id;
    },
    projectOccurrence,
    gateAssess,
  };
}

describe("private project authoring recovery", () => {
  test("surfaces KST_AUTHORED_SITE_MATCH_AMBIGUOUS only as non-blocking successful candidate metadata", () => {
    const report = Object.freeze({
      groupCount: 1,
      candidateCount: 2,
      groups: Object.freeze([]),
      truncated: true,
    });
    const diagnostics = Object.freeze([
      Object.freeze({
        code: "KST_AUTHORED_SITE_MATCH_AMBIGUOUS" as const,
        fault: "user" as const,
        report,
      }),
    ] as const);
    expect(
      projectAuthoringInformationalDiagnosticsV1({
        authoredSites: { diagnostics } as never,
      }),
    ).toBe(diagnostics);
    expect(
      projectAuthoringInformationalDiagnosticsV1({
        authoredSites: { diagnostics: Object.freeze([]) } as never,
      }),
    ).toBeUndefined();
    expect(projectAuthoringInformationalDiagnosticsV1({})).toBeUndefined();
  });

  test("returns the preparer's exact normalized source no-op before occurrence and gate work", async () => {
    const normalizedWork = Object.freeze({ mode: "warm" }) as PreparationAttempt["work"];
    const basis = harness().snapshot;
    const h = harness(
      { kind: "cancelled" },
      {
        outcome: { kind: "normalized-source-noop", snapshot: basis },
        work: normalizedWork,
      },
    );
    const original = E.encode('export function App() { return <div class="same" />; }');
    const result = await h.coordinator.assess(
      {
        kind: "project-source",
        change: {
          kind: "source-change",
          version: 1,
          basis: h.snapshot,
          changes: [
            {
              operation: "replace-source-unit",
              path: "app/main.tsx",
              expectedContentHash: await sourceContentHash(original),
              source: E.encode('export function App() { return <div className="same" />; }'),
            },
          ],
        },
        derivationContext: h.derivationContext,
      },
      new AbortController().signal,
    );

    expect(result).toMatchObject({ kind: "unchanged", snapshot: basis });
    if (result.kind !== "unchanged") return;
    expect(result.snapshot).toBe(basis);
    expect(result.work.preparation).toEqual([normalizedWork]);
    expect(result.work.history).toEqual([]);
    expect(result.work.gate).toEqual([]);
    expect(h.projectOccurrence).not.toHaveBeenCalled();
    expect(h.gateAssess).not.toHaveBeenCalled();
  });

  test("recovers the exact accepted revision and preserves terminal work", async () => {
    const diagnostics = [
      {
        code: "KST_AUTHORING_COORDINATION_FAILED",
        fault: "system" as const,
        message: "retained recovery failure",
        repair: { id: "report-system-fault", params: { reason: "missing-material" } },
      },
    ] as const;
    const h = harness({ kind: "held", diagnostics });
    const result = await h.coordinator.recoverAccepted(
      {
        snapshot: h.snapshot,
        derivationContext: h.derivationContext,
        reason: "accepted-facts-missing",
      },
      new AbortController().signal,
    );
    expect(result.outcome).toEqual({ kind: "held", diagnostics });
    expect(h.recover).toHaveBeenCalledOnce();
    const [basis, reason] = h.recover.mock.calls[0]! as unknown as [
      Record<string, unknown>,
      string,
    ];
    expect(basis.kind).toBe("accepted-revision");
    expect(basis.acceptedRevision).toBe(h.accepted);
    expect(basis.derivationContext).toEqual(h.derivationContext);
    expect(reason).toBe("accepted-facts-missing");
    expect(result.work.history).toEqual([]);
    expect(result.work.preparation).toEqual([h.preparationWork]);
    expect(Object.isFrozen(result.work.preparation)).toBe(true);
    expect(h.prepare).not.toHaveBeenCalled();
  });

  test("stale basis, cancellation and unknown reasons never invoke recovery", async () => {
    const h = harness();
    const request = {
      snapshot: h.snapshot,
      derivationContext: h.derivationContext,
      reason: "accepted-facts-missing" as const,
    };
    const cancelled = new AbortController();
    cancelled.abort();
    expect((await h.coordinator.recoverAccepted(request, cancelled.signal)).outcome.kind).toBe(
      "cancelled",
    );
    expect(
      (
        await h.coordinator.recoverAccepted(
          {
            ...request,
            snapshot: {
              ...h.snapshot,
              accepted: { ...h.snapshot.accepted, acceptedRecordId: `aprr3_b3:${"6".repeat(32)}` },
            },
          },
          new AbortController().signal,
        )
      ).outcome.kind,
    ).toBe("stale");
    expect(
      (
        await h.coordinator.recoverAccepted(
          {
            ...request,
            // @ts-expect-error Private JS callers still cannot invent a recovery mode.
            reason: "hidden-full-rebuild",
          },
          new AbortController().signal,
        )
      ).outcome.kind,
    ).toBe("held");
    expect(h.recover).not.toHaveBeenCalled();
  });

  test("native history holds retain the native basis phase without invoking the preparer", async () => {
    const h = harness();
    const result = await h.coordinator.recoverNative(
      {
        request: {
          kind: "native-reconciliation",
          candidateKey: { head: h.accepted.head },
          contentAcknowledgement: { exact: "acknowledgement" },
        } as unknown as Parameters<typeof h.coordinator.recoverNative>[0]["request"],
        reason: "acknowledged-content-facts-missing",
      },
      new AbortController().signal,
    );
    expect(result.outcome.kind).toBe("held");
    expect(result.work.history.map((row) => row.phase)).toEqual(["native-basis"]);
    expect(h.loadNativeAcceptedBasis).toHaveBeenCalledWith({
      accepted: h.snapshot.accepted,
      acknowledgement: { exact: "acknowledgement" },
    });
    expect(h.recover).not.toHaveBeenCalled();
  });

  test("keeps the first default for a retried saved native revision and recaptures for a new revision", async () => {
    const h = harness();
    const candidateKey = {
      head: h.accepted.head,
      workspace: {
        attachmentId: "native",
        bindingIncarnation: 1,
        generation: 1,
        contentId: "saved-one",
      },
      derivationFingerprint: "context-one",
    };
    const request = {
      kind: "native-reconciliation",
      candidateKey,
      contentAcknowledgement: { exact: "acknowledgement" },
    } as unknown as Parameters<typeof h.coordinator.assess>[0];
    const signal = new AbortController().signal;
    expect((await h.coordinator.assess(request, signal)).kind).toBe("held");
    h.setDefaultMilestoneId("ms1_later");
    expect((await h.coordinator.assess(request, signal)).kind).toBe("held");
    expect(h.readDefaultMilestoneId).toHaveBeenCalledTimes(1);
    const next = {
      ...request,
      candidateKey: {
        ...candidateKey,
        workspace: { ...candidateKey.workspace, generation: 2, contentId: "saved-two" },
      },
    } as Parameters<typeof h.coordinator.assess>[0];
    expect((await h.coordinator.assess(next, signal)).kind).toBe("held");
    expect(h.readDefaultMilestoneId).toHaveBeenCalledTimes(2);
  });

  test("rejects recovered results that omit the requested role and erases recovery from the bound facade", async () => {
    const ref = {
      projectFactSnapshotId: `b3:${"7".repeat(32)}`,
      derivationContextId: context().id,
    } as const;
    const h = harness({
      kind: "recovered",
      facts: { kind: "native-reconciliation", acceptedFacts: ref, acknowledgedContentFacts: ref },
    });
    const result = await h.coordinator.recoverAccepted(
      {
        snapshot: h.snapshot,
        derivationContext: h.derivationContext,
        reason: "project-opening",
      },
      new AbortController().signal,
    );
    expect(result.outcome.kind).toBe("held");
    expect(result.work.preparation).toEqual([h.preparationWork]);
    const bound = bindProjectAuthoringSessionFifo(h.coordinator, (work) => work());
    // Trusted host composition installs the fill service through the bound facade.
    expect(Object.keys(bound).sort()).toEqual(["assess", "commit", "configureOperations"]);
    expect("recoverAccepted" in bound || "recoverNative" in bound).toBe(false);
  });

  test("refuses recovery after the authoring lifecycle is disposed", async () => {
    const h = harness();
    await expect(disposeProjectAuthoringAttemptsV1(h.coordinator)).resolves.toEqual([]);
    const result = await h.coordinator.recoverAccepted(
      {
        snapshot: h.snapshot,
        derivationContext: h.derivationContext,
        reason: "accepted-facts-missing",
      },
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      outcome: { kind: "held", diagnostics: [{ code: "KST_AUTHORING_COORDINATION_FAILED" }] },
      work: { preparation: [], history: [] },
    });
    expect(h.recover).not.toHaveBeenCalled();
  });
});
