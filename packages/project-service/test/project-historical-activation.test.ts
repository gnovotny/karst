import { describe, expect, it, vi } from "vitest";
import type { ProjectViewSelectionV1 } from "@karst/authoring/project-history-metadata";
import { createProjectHistoryService } from "../src/project-history.js";
import { serializeProjectDelivery } from "../src/project-delivery-order.js";
import { projectLifecycleFailure } from "../src/project-lifecycle.js";

const retainedPublication = vi.hoisted(() => vi.fn());
vi.mock("../src/publication-store.js", async (original) => ({
  ...(await original<typeof import("../src/publication-store.js")>()),
  retainedProjectPublicationFromAcceptedRevision: retainedPublication,
}));

import { ecosystemGraphIdentity } from "../src/project-dependencies.js";
import {
  createHistoricalProjectActivationPort,
  retainedPublicationMatchesInstallation,
  type CreateHistoricalProjectActivationPortInput,
} from "../src/project-historical-activation.js";

const selected = {
  mode: "historical" as const,
  generation: 7,
  target: {
    acceptedRevisionId: `apr2_b3:${"a".repeat(32)}` as const,
    acceptedRecordId: `aprr3_b3:${"b".repeat(32)}` as const,
  },
  origin: { kind: "revision" as const },
};

function port(overrides: Partial<CreateHistoricalProjectActivationPortInput> = {}) {
  const loaded = Object.freeze({
    kind: "loaded" as const,
    value: Object.freeze({
      ...selected.target,
      head: {
        sessionId: "session",
        walEpoch: "epoch",
        seq: 2,
        projectId: `npr2_b3:${"c".repeat(32)}`,
      },
    }),
    material: Object.freeze({ deliveryIntent: { intentId: `pdi4_b3:${"d".repeat(32)}` } }),
    work: Object.freeze({}),
  });
  const history = { loadAcceptedRevision: vi.fn(async () => loaded) };
  const lifecycle = {
    inspect: vi.fn(),
    reconcileHistorical: vi.fn(),
    prepareEarlyCandidate: vi.fn(),
    discardEarlyCandidate: vi.fn(),
  };
  const promotions = { promoteSelection: vi.fn() };
  const input = {
    history,
    lifecycle,
    promotions,
    latestAccepted: () => selected.target,
    runIfCurrent: async <T>(_selection: unknown, operation: () => Promise<T>) => ({
      kind: "current" as const,
      value: await operation(),
    }),
    qualify: vi.fn(async () => ({
      kind: "incompatible" as const,
      detail: "current schema differs",
    })),
    ...overrides,
  } as unknown as CreateHistoricalProjectActivationPortInput;
  return {
    activation: createHistoricalProjectActivationPort(input),
    history,
    lifecycle,
    promotions,
  };
}

describe("historical activation preflight", () => {
  it("qualifies the retained ecosystem roster against the current dependency identity and base library", () => {
    const identity = `b3:${"1".repeat(64)}` as const;
    const compilerInputs = {
      installedGraphIdentity: ecosystemGraphIdentity(identity, ["karst/db"]),
      sortedRequestedSpecifiers: ["karst/db"],
      ecosystemCandidateDigest: `b3:${"c".repeat(32)}`,
      baseClientLibraryHash: `b3:${"e".repeat(32)}`,
      ecosystemModuleHash: `b3:${"f".repeat(32)}`,
      ecosystemModuleUrl: "/ecosystem.js",
      browserShellDigest: `b3:${"e".repeat(32)}`,
    } as const;
    const installed = {
      dependencyIdentity: identity,
      clientLibraryHash: compilerInputs.baseClientLibraryHash,
    };
    expect(retainedPublicationMatchesInstallation(compilerInputs, installed)).toBe(true);
    expect(
      retainedPublicationMatchesInstallation(compilerInputs, {
        ...installed,
        dependencyIdentity: `b3:${"2".repeat(64)}`,
      }),
    ).toBe(false);
    expect(
      retainedPublicationMatchesInstallation(
        { ...compilerInputs, sortedRequestedSpecifiers: ["karst/ui"] },
        installed,
      ),
    ).toBe(false);
    // A source checkout keeps the "source-checkout" release term across a runtime rebuild; the
    // rebuilt base library still holds the retained application.
    expect(
      retainedPublicationMatchesInstallation(compilerInputs, {
        ...installed,
        clientLibraryHash: `b3:${"d".repeat(32)}`,
      }),
    ).toBe(false);
  });

  it("refuses a target other than the pinned historical selector before reading or changing serving", async () => {
    const fixture = port();
    const result = await fixture.activation.activate({
      selection: selected,
      target: { ...selected.target, acceptedRecordId: `aprr3_b3:${"e".repeat(32)}` },
    });
    expect(result).toMatchObject({ kind: "held", reason: "stale-selection" });
    expect(fixture.history.loadAcceptedRevision).not.toHaveBeenCalled();
    expect(fixture.lifecycle.reconcileHistorical).not.toHaveBeenCalled();
    expect(fixture.promotions.promoteSelection).not.toHaveBeenCalled();
  });

  it("holds an incompatible retained target before publication or lifecycle changes", async () => {
    retainedPublication.mockResolvedValueOnce(Object.freeze({}));
    const fixture = port();
    const result = await fixture.activation.activate({
      selection: selected,
      target: selected.target,
    });
    expect(result).toMatchObject({
      kind: "held",
      reason: "incompatible",
      detail: "current schema differs",
    });
    expect(fixture.history.loadAcceptedRevision).toHaveBeenCalledWith(selected.target);
    expect(fixture.lifecycle.reconcileHistorical).not.toHaveBeenCalled();
    expect(fixture.promotions.promoteSelection).not.toHaveBeenCalled();
  });

  it("lets restore deliver while an overlapping view activation finishes qualification, and discards the view's early candidate", async () => {
    const latest = { ...selected.target, acceptedRecordId: `aprr3_b3:${"e".repeat(32)}` as const };
    const key = "historical-restore-order";
    let selection: ProjectViewSelectionV1 = { mode: "latest", generation: 0 };
    let releaseQualification!: () => void;
    let enteredQualification!: () => void;
    let enteredRestore!: () => void;
    const qualification = new Promise<void>((resolve) => {
      releaseQualification = resolve;
    });
    const qualifying = new Promise<void>((resolve) => {
      enteredQualification = resolve;
    });
    const restoring = new Promise<void>((resolve) => {
      enteredRestore = resolve;
    });
    const publication = { receipt: { publicationRef: "retained", versionId: "version" } };
    retainedPublication.mockResolvedValue(publication);
    const history = {
      readViewSelection: async () => selection,
      accepted: () => latest,
      readHistoryOperationReceipt: async () => null,
      readRestoreAcceptance: async () => null,
      readRevisionAnnotation: async () => ({ sequence: 1 }),
      loadAcceptedRevision: async (target: typeof selected.target) => ({
        kind: "loaded",
        value: {
          ...target,
          head: {
            sessionId: "session",
            walEpoch: "epoch",
            seq: 2,
            projectId: `npr2_b3:${"c".repeat(32)}`,
          },
        },
        material: { deliveryIntent: { intentId: `pdi4_b3:${"d".repeat(32)}` } },
        work: {},
      }),
      mutateHistory: async (_id: string, operation: { kind: string }) => {
        if (operation.kind === "view-revision") selection = { ...selected, generation: 1 };
        if (operation.kind === "view-latest")
          selection = { mode: "latest", generation: selection.generation + 1 };
        if (operation.kind === "bind-restore")
          return {
            value: {
              current: latest,
              target: selected.target,
              selectionGeneration: selection.generation,
              metadata: {},
              provenance: { kind: "revision" },
            },
          };
        return { value: selection };
      },
    };
    let activation!: ReturnType<typeof createHistoricalProjectActivationPort>;
    const delivery = vi.fn(async () => ({ ...latest, delivery: {} }));
    const service = await createProjectHistoryService({
      history: history as never,
      workspace: {
        setHistoricalMode: async () => undefined,
        restoreAccepted: async () => {
          enteredRestore();
          return serializeProjectDelivery(key, delivery);
        },
      } as never,
      activate: (request) => activation.activate(request),
      status: async () => ({}),
      useAuthoring: (operation) => operation(),
    });
    const reconcileHistorical = vi.fn(async () =>
      projectLifecycleFailure("runtime-unproved", "fixture unavailable"),
    );
    const prepareEarlyCandidate = vi.fn();
    const discardEarlyCandidate = vi.fn();
    activation = createHistoricalProjectActivationPort({
      history: history as never,
      lifecycle: {
        deliveryKey: key,
        reconcileHistorical,
        prepareEarlyCandidate,
        discardEarlyCandidate,
      } as never,
      promotions: { promoteSelection: vi.fn() } as never,
      latestAccepted: () => latest,
      currentSelection: service.selectionSnapshot,
      runIfCurrent: service.runIfCurrent,
      qualify: async () => {
        enteredQualification();
        await qualification;
        return { kind: "compatible" };
      },
    });
    const view = service.history({
      kind: "view_revision",
      operationId: "view-overlap",
      target: { kind: "revision", selector: selected.target },
    });
    await qualifying;
    const restore = service.history({
      kind: "restore_revision",
      operationId: "restore-overlap",
      target: { kind: "view" },
    });
    await restoring;
    releaseQualification();
    expect(await restore).toMatchObject({ outcome: "served" });
    expect(await view).toMatchObject({
      outcome: "served",
      value: { activation: { reason: "stale-selection" } },
    });
    expect(delivery).toHaveBeenCalledOnce();
    expect(service.selectionSnapshot().mode).toBe("latest");
    // Handoff (b): the qualified view was sent early, and its superseded selection discarded it
    // (as did the activation of latest that followed); the lifecycle discards by publication.
    expect(prepareEarlyCandidate).toHaveBeenNthCalledWith(1, publication);
    expect(discardEarlyCandidate).toHaveBeenNthCalledWith(1, "retained");
    expect(discardEarlyCandidate).toHaveBeenCalledTimes(prepareEarlyCandidate.mock.calls.length);
    service.close();
  });

  it("a restart over an incompatible historical view returns to latest, which activates unqualified", async () => {
    const latest = { ...selected.target, acceptedRecordId: `aprr3_b3:${"e".repeat(32)}` as const };
    let selection: ProjectViewSelectionV1 = { ...selected, generation: 1 };
    const publication = { receipt: { publicationRef: "retained", versionId: "version" } };
    retainedPublication.mockResolvedValue(publication);
    const history = {
      readViewSelection: async () => selection,
      accepted: () => latest,
      loadAcceptedRevision: async (target: typeof selected.target) => ({
        kind: "loaded",
        value: {
          ...target,
          head: {
            sessionId: "session",
            walEpoch: "epoch",
            seq: 2,
            projectId: `npr2_b3:${"c".repeat(32)}`,
          },
        },
        material: { deliveryIntent: { intentId: `pdi4_b3:${"d".repeat(32)}` } },
        work: {},
      }),
      mutateHistory: async (_id: string, operation: { kind: string }) => {
        if (operation.kind === "view-latest")
          selection = { mode: "latest", generation: selection.generation + 1 };
        return { value: selection };
      },
    };
    let activation!: ReturnType<typeof createHistoricalProjectActivationPort>;
    const service = await createProjectHistoryService({
      history: history as never,
      workspace: { setHistoricalMode: async () => undefined } as never,
      activate: (request) => activation.activate(request),
      status: async () => ({}),
      useAuthoring: (operation) => operation(),
    });
    const qualify = vi.fn(async () => ({
      kind: "incompatible" as const,
      detail: "installed runtime changed",
    }));
    const reconcileHistorical = vi.fn(async (..._args: unknown[]) =>
      projectLifecycleFailure("runtime-unproved", "fixture stops here"),
    );
    activation = createHistoricalProjectActivationPort({
      history: history as never,
      lifecycle: {
        deliveryKey: "restart-latest",
        reconcileHistorical,
        prepareEarlyCandidate: () => undefined,
        discardEarlyCandidate: () => undefined,
      } as never,
      promotions: { promoteSelection: vi.fn() } as never,
      latestAccepted: () => latest,
      currentSelection: service.selectionSnapshot,
      runIfCurrent: service.runIfCurrent,
      qualify,
    });
    const recovered = await service.recoverSelection();
    expect(recovered?.diagnostics[0]).toMatchObject({
      code: "KST_HISTORY_TARGET_NOT_ACTIVATABLE",
      repair: { params: { reason: "runtime-incompatible" } },
    });
    // Only the historical target was qualified; latest went on to its lifecycle activation.
    expect(qualify).toHaveBeenCalledOnce();
    expect(reconcileHistorical).toHaveBeenCalledOnce();
    expect(reconcileHistorical.mock.calls[0]![1]).toMatchObject({
      acceptedRecordId: latest.acceptedRecordId,
    });
    expect(service.selectionSnapshot()).toEqual({ mode: "latest", generation: 2 });
    service.close();
  });

  it("reports the concrete lifecycle failure when a compatible target cannot activate", async () => {
    const publication = {
      receipt: { publicationRef: "retained-publication", versionId: "retained-version" },
    };
    retainedPublication.mockResolvedValueOnce(publication);
    const fixture = port({ qualify: async () => ({ kind: "compatible" }) });
    fixture.lifecycle.inspect.mockResolvedValue({ ok: true, status: "absent" });
    fixture.lifecycle.reconcileHistorical.mockResolvedValue(
      projectLifecycleFailure("runtime-unproved", "selected runtime readiness was not proved"),
    );
    expect(
      await fixture.activation.activate({ selection: selected, target: selected.target }),
    ).toMatchObject({
      kind: "held",
      reason: "activation-failed",
      detail:
        "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN: runtime-unproved: selected runtime readiness was not proved",
    });
    expect(fixture.promotions.promoteSelection).not.toHaveBeenCalled();
    // Handoff (b): the target was sent before its activation, and the refusal discarded it.
    const order = (mock: { mock: { invocationCallOrder: number[] } }) =>
      mock.mock.invocationCallOrder[0]!;
    expect(fixture.lifecycle.prepareEarlyCandidate).toHaveBeenCalledExactlyOnceWith(publication);
    expect(fixture.lifecycle.discardEarlyCandidate).toHaveBeenCalledExactlyOnceWith(
      "retained-publication",
    );
    expect(order(fixture.lifecycle.prepareEarlyCandidate)).toBeLessThan(
      order(fixture.lifecycle.reconcileHistorical),
    );
    expect(order(fixture.lifecycle.reconcileHistorical)).toBeLessThan(
      order(fixture.lifecycle.discardEarlyCandidate),
    );
  });
});
