import { buildCanonicalProjectSource } from "@karst/atlas";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { modelToolContentV1 } from "@karst/authoring-surface/model-tool-text";
import { hashCanonicalId } from "@karst/crypto";
import { projectBrowserHistoryResultV1 } from "@karst/authoring-surface/project-history-browser";
import { createCoreAuthoringSurfaceDefinition } from "@karst/authoring-surface/agent-protocol-core";
import { projectionFor } from "@karst/authoring-surface/final-authoring-surface";
import { createMcpServerForSurface } from "@karst/authoring-surface/mcp-server-for-surface";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoryAnnotations } from "../../authoring/src/accepted-project-history/annotations.js";
import type { NativeAcceptedProjectHistory } from "@karst/authoring/project-session";
import type { AcceptedProjectRevisionV3 } from "@karst/authoring";
import {
  type ProjectViewSelectionV1,
  UNCHANGED_RESTORE_DELIVERY_V1,
  UNKNOWN_RESTORE_DELIVERY_V1,
} from "@karst/authoring/project-history-metadata";
import type { ProjectWorkspaceCoordinator } from "../src/paused-binding.js";
import { createHistoryWorkspaceCoordinator } from "../src/history-workspace-coordinator.js";
import { createProjectHistoryService } from "../src/project-history.js";
import { PROJECT_FOUNDATION_STATUS } from "../src/control-protocol.js";

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});
const selector = (n: number) => ({
  acceptedRevisionId: `apr2_b3:${String(n).repeat(32)}` as const,
  acceptedRecordId: `aprr3_b3:${String(n).repeat(32)}` as const,
});
const old = selector(1),
  latest = selector(2);
async function fixture() {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  db.exec(`CREATE TABLE accepted_entries (sequence INTEGER PRIMARY KEY, accepted_revision_id TEXT,
    accepted_record_id TEXT, UNIQUE(accepted_revision_id,accepted_record_id));
    CREATE TABLE store_meta (singleton INTEGER PRIMARY KEY, current_sequence INTEGER);
    INSERT INTO store_meta VALUES (1,1);`);
  HistoryAnnotations.initialize(db);
  const annotations = new HistoryAnnotations(() => db);
  for (const [sequence, accepted] of [old, latest].entries()) {
    db.prepare("INSERT INTO accepted_entries VALUES (?,?,?)").run(
      sequence,
      accepted.acceptedRevisionId,
      accepted.acceptedRecordId,
    );
    annotations.insertAccepted(
      sequence,
      accepted,
      {
        title: `Revision ${sequence}`,
        description: null,
        milestoneId: null,
        titleSource: "supplied",
        titleFormatVersion: null,
      },
      null,
      sequence === 0 ? "opening" : "agent",
    );
  }
  const load = vi.fn(async (target: typeof old) => ({
    kind: "loaded",
    value: {
      ...target,
      head: {
        sessionId: "test",
        walEpoch: "test",
        seq: target.acceptedRevisionId === old.acceptedRevisionId ? 0 : 1,
        projectId: `npr2_b3:${"3".repeat(32)}`,
      },
    },
    material: {
      source: { files: [{ path: "src/App.tsx", bytes: new TextEncoder().encode("older source") }] },
      assets: { assets: [] },
    },
  }));
  let currentAccepted = latest;
  const history = {
    readViewSelection: async () => annotations.viewSelection(),
    mutateHistory: async (id: string, op: Parameters<HistoryAnnotations["mutate"]>[1]) =>
      annotations.mutate(id, op),
    readHistoryPage: async (query: Parameters<HistoryAnnotations["historyPage"]>[0]) =>
      annotations.historyPage(query),
    readMilestoneMembersPage: async (
      query: Parameters<HistoryAnnotations["milestoneMembersPage"]>[0],
    ) => annotations.milestoneMembersPage(query),
    readRevisionAnnotation: async (target: typeof old) => annotations.annotation(target),
    readMilestone: async (id: string) => annotations.milestone(id),
    readHistoryOperationReceipt: async (id: string) => annotations.operationReceipt(id),
    readRestoreAcceptance: async (id: string) => annotations.restoreAcceptance(id),
    resolveRevisionRef: async (ref: string) => annotations.resolveRef(ref, 7),
    accepted: () => currentAccepted,
    revisionShortLength: () => 7,
    loadAcceptedRevision: load,
  } as unknown as NativeAcceptedProjectHistory;
  const restoreAccepted = vi.fn(async () => ({
    ...latest,
    head: { sessionId: "test", walEpoch: "test", seq: 1, projectId: `npr2_b3:${"3".repeat(32)}` },
    delivery: UNCHANGED_RESTORE_DELIVERY_V1,
  }));
  const retryRestoreDelivery = vi.fn(async () => UNKNOWN_RESTORE_DELIVERY_V1);
  const workspace = {
    setHistoricalMode: vi.fn(async () => undefined),
    restoreAccepted,
    retryRestoreDelivery,
  } as unknown as ProjectWorkspaceCoordinator;
  // Whether any conversation's project source-target draft is dirty, as the coordinator reports it.
  const drafts = { dirty: false };
  const dirtySourceDrafts = vi.fn(async () => drafts.dirty);
  const activate = vi.fn(async ({ selection }: { selection: ProjectViewSelectionV1 }) => ({
    kind: "held" as const,
    selection,
    reason: "incompatible" as const,
    detail: "retained runtime differs",
  }));
  const emitted: unknown[] = [];
  const input = {
    history,
    workspace,
    dirtySourceDrafts,
    activate,
    status: async () => ({ latest }),
    emit: (event: unknown) => {
      emitted.push(event);
    },
    useAuthoring: async <T>(operation: () => Promise<T>) => operation(),
  };
  return {
    service: await createProjectHistoryService(input),
    db,
    input,
    history,
    annotations,
    workspace,
    restoreAccepted,
    retryRestoreDelivery,
    activate,
    drafts,
    dirtySourceDrafts,
    load,
    emitted,
    setCurrentAccepted: (accepted: typeof old) => {
      currentAccepted = accepted;
    },
  };
}

describe("project history selection and restoration", () => {
  it("validates live history result arms through the SDK's advertised output schemas", async () => {
    const f = await fixture();
    const digest = "9".repeat(32);
    const acceptedRevision: AcceptedProjectRevisionV3 = {
      revision: 3,
      ...latest,
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      head: { sessionId: "test", walEpoch: "test", seq: 1, projectId: `npr2_b3:${digest}` },
      sourceManifestId: `sm1_b3:${digest}`,
      projectAssetManifestId: `pam1_b3:${digest}`,
      derivedManifestId: `dm2_b3:${digest}`,
      normalizedProjectRevisionId: `npr2_b3:${digest}`,
      derivationAuthority: { kind: "derivation-context", derivationContextId: `dc1_b3:${digest}` },
      admission: {
        revision: 3,
        proofId: `aap3_b3:${digest}`,
        preparedRevisionId: `prep3_b3:${digest}`,
        assessment: { kind: "admission-assessment", admissionAssessmentId: `aa2_b3:${digest}` },
      },
      authoredSites: { rosterId: `b3:${digest}`, lineageWitnessIds: [] },
      clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
      serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
    };
    const status = {
      ...PROJECT_FOUNDATION_STATUS,
      diagnostics: [
        {
          code: "KST_INTERNAL_FAULT",
          fault: "system" as const,
          message: "measured failure",
          repair: { id: "report-system-fault", params: { durationMs: 0.5 } },
        },
      ],
      baselineCost: {
        revision: 1 as const,
        capture: null,
        derivation: {
          kind: "derivation" as const,
          fullDerivation: true as const,
          filesParsed: 0,
          filesNormalized: 0,
          filesReconciled: 0,
          durationMs: 0.5,
          outcome: "success" as const,
        },
      },
    };
    const service = await createProjectHistoryService({
      ...f.input,
      history: { ...f.history, accepted: () => acceptedRevision },
      status: async () => status,
    });
    const surface = createCoreAuthoringSurfaceDefinition(projectionFor(undefined)).createSurface({
      history: service.history,
    });
    const server = createMcpServerForSurface(surface);
    const client = new Client({ name: "history-output-schema-test", version: "1" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({
        name,
        arguments: args,
        _meta: {
          "io.karst/invocation": { revision: 1, id: `ati1_b3:${"e".repeat(32)}` },
        },
      });
      expect(result.isError).toBeFalsy();
      expect(result.content).toEqual(modelToolContentV1(result.structuredContent));
      return result.structuredContent;
    };
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      await client.listTools();
      expect(await call("read_history", { query: { kind: "status" } })).toMatchObject({
        outcome: "served",
        value: { project: status, latest: acceptedRevision },
      });
      expect(
        await call("read_history", { query: { kind: "status", waitForDeliveryMs: 30_000 } }),
      ).toMatchObject({ outcome: "served", value: { project: status, latest: acceptedRevision } });
      expect(await call("read_history", { query: { kind: "revisions" } })).toMatchObject({
        outcome: "served",
        value: {
          entries: expect.arrayContaining([
            expect.objectContaining({ annotation: expect.any(Object) }),
          ]),
        },
      });
      expect(
        await call("read_history", {
          query: { kind: "source", selector: old, path: "src/App.tsx" },
        }),
      ).toMatchObject({ outcome: "served", value: { basis: "retained-revision", sequence: 0 } });
      expect(
        await call("read_history", {
          query: { kind: "source", selector: { ref: "#0" }, path: "src/App.tsx" },
        }),
      ).toMatchObject({ outcome: "served", value: { selector: old, sequence: 0 } });
      expect(
        await call("read_history", { query: { kind: "revision", selector: { ref: "2222" } } }),
      ).toMatchObject({
        outcome: "served",
        value: { revision: { accepted: latest, sequence: 1 } },
      });
      expect(
        await call("update_history", {
          operationId: "schema-create",
          operation: { kind: "create-milestone", title: "Release" },
        }),
      ).toMatchObject({ outcome: "served", value: { value: { memberCount: 0 } } });
      expect(
        await call("view_revision", {
          operationId: "schema-view",
          target: { kind: "revision", selector: old },
        }),
      ).toMatchObject({ outcome: "served", value: { activation: { kind: "held" } } });
      expect(
        await call("restore_revision", { operationId: "schema-restore", target: { kind: "view" } }),
      ).toMatchObject({
        outcome: "served",
        value: { outcome: "unchanged", delivery: UNCHANGED_RESTORE_DELIVERY_V1 },
      });
      expect(
        await call("read_history", {
          query: { kind: "source", selector: old, path: "missing.ts" },
        }),
      ).toMatchObject({
        outcome: "refused",
        diagnostics: [{ code: "KST_HISTORY_REQUEST_INVALID" }],
      });
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  });

  it("persists a failed historical selection, fences authoring, and replays without reselecting an old generation", async () => {
    const f = await fixture();
    const request = {
      kind: "view_revision" as const,
      operationId: "view-old",
      target: { kind: "revision" as const, selector: old },
    };
    expect(await f.service.history(request)).toMatchObject({
      outcome: "served",
      value: {
        selection: { mode: "historical", generation: 1 },
        activation: { kind: "held", diagnostics: [{ code: "KST_HISTORY_TARGET_NOT_ACTIVATABLE" }] },
      },
    });
    await expect(f.service.authoringGuard()).rejects.toMatchObject({
      code: "KST_HISTORY_STATE_CONFLICT",
      reason: "historical-mode",
    });
    const reopened = await createProjectHistoryService(f.input);
    expect(await reopened.currentSelection()).toMatchObject({
      mode: "historical",
      generation: 1,
      target: old,
    });
    expect(
      await reopened.history({
        kind: "view_revision",
        operationId: "latest",
        target: { kind: "latest" },
      }),
    ).toMatchObject({ outcome: "served", value: { selection: { mode: "latest", generation: 2 } } });
    await expect(reopened.authoringGuard()).resolves.toBeUndefined();
    const calls = f.activate.mock.calls.length;
    const again = await createProjectHistoryService(f.input);
    expect(
      await again.history({
        kind: "view_revision",
        operationId: "latest",
        target: { kind: "latest" },
      }),
    ).toMatchObject({
      outcome: "served",
      value: { activation: "replayed", selection: { mode: "latest", generation: 2 } },
    });
    expect(f.activate).toHaveBeenCalledTimes(calls);
    expect(await reopened.history(request)).toMatchObject({
      outcome: "served",
      value: { activation: "superseded" },
    });
    expect(await reopened.currentSelection()).toEqual({ mode: "latest", generation: 2 });
    expect(f.activate).toHaveBeenCalledTimes(calls);
    expect(f.annotations.historyPage({ limit: 10 }).entries).toHaveLength(2);
    expect(f.restoreAccepted).not.toHaveBeenCalled();
  });

  it("restart reports a held historical selection with its reason and serves latest", async () => {
    const f = await fixture();
    await f.service.history({
      kind: "view_revision",
      operationId: "view-old",
      target: { kind: "revision", selector: old },
    });
    f.activate.mockImplementation(async ({ selection }) =>
      selection.mode === "latest"
        ? ({ kind: "active", selection, record: {} } as never)
        : { kind: "held", selection, reason: "incompatible", detail: "retained runtime differs" },
    );
    const reopened = await createProjectHistoryService(f.input);
    const recovered = await reopened.recoverSelection();
    expect(recovered).toMatchObject({
      kind: "returned-to-latest",
      diagnostics: [
        {
          code: "KST_HISTORY_TARGET_NOT_ACTIVATABLE",
          repair: { id: "choose-history-target", params: { reason: "runtime-incompatible" } },
        },
      ],
    });
    expect(recovered!.diagnostics).toHaveLength(1);
    expect(recovered!.diagnostics[0]!.message).toContain(old.acceptedRevisionId);
    expect(f.activate).toHaveBeenLastCalledWith({
      selection: { mode: "latest", generation: 2 },
      target: latest,
    });
    expect(await reopened.currentSelection()).toEqual({ mode: "latest", generation: 2 });
    expect(f.workspace.setHistoricalMode).toHaveBeenLastCalledWith(false);
    await expect(reopened.authoringGuard()).resolves.toBeUndefined();
  });

  it("pins a milestone return target through rename and deletion", async () => {
    const f = await fixture();
    const created = f.annotations.mutate("create", { kind: "create-milestone", title: "Release" })
      .value as { id: string };
    f.annotations.mutate("complete", {
      kind: "complete-milestone",
      milestoneId: created.id,
      expectedVersion: 0,
      target: old,
    });
    await f.service.history({
      kind: "view_revision",
      operationId: "view",
      target: { kind: "milestone", milestoneId: created.id },
    });
    f.annotations.mutate("rename", {
      kind: "edit-milestone",
      milestoneId: created.id,
      expectedVersion: 1,
      title: "Renamed",
    });
    f.annotations.mutate("delete", {
      kind: "delete-milestone",
      milestoneId: created.id,
      expectedVersion: 2,
    });
    expect(await f.service.currentSelection()).toMatchObject({
      target: old,
      origin: { milestoneTitle: "Release" },
    });
    expect(
      await f.service.history({
        kind: "restore_revision",
        operationId: "restore",
        target: { kind: "view" },
      }),
    ).toMatchObject({
      outcome: "served",
      value: { outcome: "unchanged", target: old, accepted: latest },
    });
    expect(f.restoreAccepted).toHaveBeenCalledWith(
      expect.anything(),
      latest,
      expect.objectContaining({
        metadata: { milestoneId: null },
        restoreProvenance: {
          kind: "milestone",
          operationId: "restore",
          milestoneId: created.id,
          milestoneTitle: "Release",
          target: old,
        },
      }),
    );
  });

  it("records undo and redo only for Helm's route: another caller's undo: id is a plain restore", async () => {
    const f = await fixture();
    const restore = (operationId: string) => ({
      kind: "restore_revision" as const,
      operationId,
      target: { kind: "revision" as const, selector: old },
    });
    await f.service.history(restore("undo:agent"));
    expect(f.restoreAccepted).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ operationId: "undo:agent", origin: "restore" }),
    );
    await f.service.helmHistory(restore("undo:helm"));
    expect(f.restoreAccepted).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ operationId: "undo:helm", origin: "undo" }),
    );
    await f.service.helmHistory(restore("redo:helm"));
    expect(f.restoreAccepted).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ origin: "redo" }),
    );
  });

  it("restores the opening for an in-place replay load, recorded karst under the load's operation", async () => {
    const f = await fixture();
    expect(await f.service.resetToOpening("replay-reset:one")).toMatchObject({
      outcome: "served",
    });
    expect(f.restoreAccepted).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        operationId: "replay-reset:one",
        origin: "karst",
        restoreProvenance: expect.objectContaining({ kind: "revision", target: old }),
      }),
    );
  });

  it("emits metadata activity after settlement once, without a source acceptance event", async () => {
    const f = await fixture();
    const request = {
      kind: "update_history" as const,
      operationId: "create-activity",
      operation: { kind: "create-milestone" as const, title: "Release" },
    };
    expect(await f.service.history(request)).toMatchObject({ outcome: "served" });
    expect(await f.service.history(request)).toMatchObject({ outcome: "served" });
    expect(f.emitted).toEqual([
      {
        kind: "history-metadata-settled",
        operationId: "create-activity",
        operation: "create-milestone",
        observationVersion: f.annotations.operationReceipt("create-activity")!.observationVersion,
      },
    ]);
  });

  it("refuses a changed displayed view before binding, then preserves a bound target through confirmation", async () => {
    const f = await fixture();
    await f.service.history({
      kind: "view_revision",
      operationId: "first-view",
      target: { kind: "revision", selector: old },
    });
    const displayed = await f.service.currentSelection();
    const request = {
      kind: "restore_revision" as const,
      operationId: "view-restore",
      target: { kind: "view" as const },
      expectedSelection: displayed,
    };
    await f.service.history({
      kind: "view_revision",
      operationId: "other-tab",
      target: { kind: "latest" },
    });
    expect(await f.service.history(request)).toMatchObject({
      outcome: "refused",
      diagnostics: [
        { code: "KST_HISTORY_STATE_CONFLICT", repair: { params: { reason: "stale-observation" } } },
      ],
    });
    expect(f.annotations.operationReceipt(request.operationId)).toBeNull();
    expect(f.restoreAccepted).not.toHaveBeenCalled();

    await f.service.history({
      kind: "view_revision",
      operationId: "second-view",
      target: { kind: "revision", selector: old },
    });
    const boundRequest = {
      ...request,
      operationId: "bound-restore",
      expectedSelection: await f.service.currentSelection(),
    };
    const confirmation = {
      assessmentId: `aa2_b3:${"a".repeat(32)}` as const,
      reasons: ["auth-effect"] as const,
    };
    f.restoreAccepted.mockResolvedValueOnce({
      kind: "confirmation-required",
      confirmation,
    } as never);
    expect(await f.service.history(boundRequest)).toMatchObject({
      outcome: "served",
      value: {
        outcome: "confirmation-required",
        target: old,
      },
    });
    await f.service.history({
      kind: "view_revision",
      operationId: "later-tab",
      target: { kind: "latest" },
    });
    expect(await f.service.history({ ...boundRequest, confirmation })).toMatchObject({
      outcome: "served",
      value: {
        outcome: "unchanged",
        target: old,
      },
    });
    expect(f.restoreAccepted).toHaveBeenLastCalledWith(
      expect.objectContaining({ value: expect.objectContaining(old) }),
      latest,
      expect.anything(),
    );
  });

  it("refuses an Undo planned against a latest that moved, binding nothing, and restores one planned against latest", async () => {
    const f = await fixture();
    // Undo planned at `latest` to restore `old`; the agent then saves `agent`.
    const undo = {
      kind: "restore_revision" as const,
      operationId: "undo:planned",
      target: { kind: "revision" as const, selector: old },
      expectedLatest: latest,
    };
    const agent = selector(3);
    f.db
      .prepare("INSERT INTO accepted_entries VALUES (?,?,?)")
      .run(2, agent.acceptedRevisionId, agent.acceptedRecordId);
    f.annotations.insertAccepted(
      2,
      agent,
      {
        title: "Agent save",
        description: null,
        milestoneId: null,
        titleSource: "supplied",
        titleFormatVersion: null,
      },
      null,
      "agent",
    );
    f.db.prepare("UPDATE store_meta SET current_sequence = 2").run();
    f.setCurrentAccepted(agent);
    expect(await f.service.history(undo)).toMatchObject({
      outcome: "refused",
      diagnostics: [
        { code: "KST_HISTORY_STATE_CONFLICT", repair: { params: { reason: "stale-observation" } } },
      ],
    });
    expect(f.annotations.operationReceipt(undo.operationId)).toBeNull();
    expect(f.restoreAccepted).not.toHaveBeenCalled();
    expect(f.history.accepted()).toEqual(agent);

    // Planned again at the agent's revision with nothing saved in between, Undo restores `latest`.
    const restored = selector(4);
    f.restoreAccepted.mockImplementationOnce(async () => {
      f.db
        .prepare("INSERT INTO accepted_entries VALUES (?,?,?)")
        .run(3, restored.acceptedRevisionId, restored.acceptedRecordId);
      f.annotations.insertAccepted(
        3,
        restored,
        {
          title: "Undo",
          description: null,
          milestoneId: null,
          titleSource: "supplied",
          titleFormatVersion: null,
        },
        { kind: "revision", target: latest, operationId: "undo:replanned" },
        "agent",
      );
      return {
        ...restored,
        head: {
          sessionId: "test",
          walEpoch: "test",
          seq: 3,
          projectId: `npr2_b3:${"5".repeat(32)}`,
        },
        delivery: UNCHANGED_RESTORE_DELIVERY_V1,
      };
    });
    expect(
      await f.service.history({
        ...undo,
        operationId: "undo:replanned",
        target: { kind: "revision", selector: latest },
        expectedLatest: agent,
      }),
    ).toMatchObject({
      outcome: "served",
      value: { outcome: "accepted", target: latest, accepted: restored },
    });
    expect(f.restoreAccepted).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ value: expect.objectContaining(latest) }),
      agent,
      expect.anything(),
    );
  });

  it("notifies selection binding before activation settles and isolates failing observers", async () => {
    const f = await fixture();
    let finishActivation: (() => void) | undefined;
    f.activate.mockImplementationOnce(async ({ selection }) => {
      await new Promise<void>((resolve) => {
        finishActivation = resolve;
      });
      return {
        kind: "held",
        selection,
        reason: "incompatible",
        detail: "retained runtime differs",
      };
    });
    const observed: Array<{ selection: ProjectViewSelectionV1; activation: unknown }> = [];
    f.service.subscribe(() => {
      throw new Error("observer failed");
    });
    const unsubscribe = f.service.subscribe(() => {
      observed.push(f.service.viewing());
    });
    const switching = f.service.history({
      kind: "view_revision",
      operationId: "notify-view",
      target: { kind: "revision", selector: old },
    });
    await vi.waitFor(() => expect(finishActivation).toBeDefined());
    expect(observed).toEqual([
      {
        selection: expect.objectContaining({ mode: "historical", generation: 1 }),
        activation: null,
      },
    ]);
    finishActivation!();
    await switching;
    expect(observed.at(-1)).toMatchObject({ activation: { kind: "held", reason: "incompatible" } });
    unsubscribe();
    await f.service.history({
      kind: "update_history",
      operationId: "notify-create",
      operation: { kind: "create-milestone", title: "Release" },
    });
    expect(observed).toHaveLength(2);
  });

  it("refuses while a source-target draft is dirty, keeping the viewing policy", async () => {
    const f = await fixture();
    await f.service.history({
      kind: "view_revision",
      operationId: "view",
      target: { kind: "revision", selector: old },
    });
    f.drafts.dirty = true;
    expect(
      await f.service.history({
        kind: "restore_revision",
        operationId: "restore",
        target: { kind: "view" },
      }),
    ).toMatchObject({
      outcome: "refused",
      diagnostics: [
        { code: "KST_HISTORY_STATE_CONFLICT", repair: { params: { reason: "dirty-draft" } } },
      ],
    });
    expect(f.dirtySourceDrafts).toHaveBeenCalledTimes(1);
    expect(f.restoreAccepted).not.toHaveBeenCalled();
    expect(await f.service.currentSelection()).toMatchObject({ mode: "historical" });
  });

  it("replays an unchanged restore without repeating writes or draft inspection", async () => {
    const f = await fixture();
    const before = await f.service.currentSelection();
    const request = {
      kind: "restore_revision" as const,
      operationId: "restore",
      target: { kind: "revision" as const, selector: latest },
    };
    const first = await f.service.history(request);
    expect(first).toMatchObject({
      outcome: "served",
      value: { outcome: "unchanged", delivery: UNCHANGED_RESTORE_DELIVERY_V1 },
    });
    f.drafts.dirty = true;
    expect(await f.service.history(request)).toEqual(first);
    expect(f.restoreAccepted).toHaveBeenCalledTimes(1);
    // From latest, a restore switches no view: no generation, no activation, no page reload.
    expect(await f.service.currentSelection()).toEqual(before);
    expect(f.activate).not.toHaveBeenCalled();
    expect(f.dirtySourceDrafts).toHaveBeenCalledTimes(1);
  });

  it("resolves a {ref} before the request runs and refuses one that names none or several", async () => {
    const f = await fixture();
    // A third entry whose revision id shares 1111 with `old`.
    const twin = {
      acceptedRevisionId: `apr2_b3:1111${"a".repeat(28)}` as const,
      acceptedRecordId: `aprr3_b3:${"a".repeat(32)}` as const,
    };
    f.db
      .prepare("INSERT INTO accepted_entries VALUES (?,?,?)")
      .run(2, twin.acceptedRevisionId, twin.acceptedRecordId);
    f.annotations.insertAccepted(
      2,
      twin,
      {
        title: "Twin",
        description: null,
        milestoneId: null,
        titleSource: "supplied",
        titleFormatVersion: null,
      },
      null,
      "agent",
    );
    const restored = await f.service.history({
      kind: "restore_revision",
      operationId: "restore-by-number",
      target: { kind: "revision", selector: { ref: "#1" } },
    });
    expect(restored).toMatchObject({
      outcome: "served",
      value: {
        outcome: "unchanged",
        target: latest,
        targetSequence: 1,
        accepted: latest,
        acceptedSequence: 1,
      },
    });
    expect(f.load).toHaveBeenLastCalledWith(latest);
    expect(
      await f.service.history({
        kind: "read_history",
        query: { kind: "revision", selector: { ref: `1111${"1".repeat(28)}` } },
      }),
    ).toMatchObject({ outcome: "served", value: { revision: { accepted: old, sequence: 0 } } });
    expect(
      await f.service.history({
        kind: "update_history",
        operationId: "annotate-by-prefix",
        operation: {
          kind: "annotate-revision",
          selector: { ref: "1111a" },
          expectedVersion: 0,
          metadata: { title: "Twin renamed" },
        },
      }),
    ).toMatchObject({ outcome: "served", value: { value: { accepted: twin, sequence: 2 } } });
    for (const ref of ["#9", "3333"])
      expect(
        await f.service.history({
          kind: "view_revision",
          operationId: `view-${ref}`,
          target: { kind: "revision", selector: { ref } },
        }),
      ).toMatchObject({
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_HISTORY_STATE_CONFLICT",
            message: `Revision ref ${JSON.stringify(ref)} names no accepted revision.`,
            repair: { id: "resolve-history-state", params: { reason: "missing-revision" } },
          },
        ],
      });
    expect(
      await f.service.history({
        kind: "view_revision",
        operationId: "view-by-number",
        target: { kind: "revision", selector: { ref: "#0" } },
      }),
    ).toMatchObject({
      outcome: "served",
      value: { selection: { mode: "historical", target: old }, targetSequence: 0 },
    });
    expect(
      await f.service.history({
        kind: "restore_revision",
        operationId: "restore-ambiguous",
        target: { kind: "revision", selector: { ref: "1111" } },
      }),
    ).toEqual({
      revision: 2,
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_HISTORY_REF_AMBIGUOUS",
          fault: "user",
          message:
            'Revision ref "1111" matches 2 revisions: #0 1111111 "Revision 0", #2 1111aaa "Twin renamed". Send a longer prefix or "#N".',
          repair: {
            id: "disambiguate-history-ref",
            params: {
              ref: "1111",
              matches: [
                { sequence: 0, short: "1111111", title: "Revision 0" },
                { sequence: 2, short: "1111aaa", title: "Twin renamed" },
              ],
            },
          },
        },
      ],
    });
    // The refused restore leaves the view on #0, as view-by-number chose it.
    expect(f.annotations.operationReceipt("restore-ambiguous")).toBeNull();
    expect(await f.service.currentSelection()).toMatchObject({ mode: "historical", target: old });
  });

  it("replays a restore sent as a ref from its receipt", async () => {
    const f = await fixture();
    const request = {
      kind: "restore_revision" as const,
      operationId: "restore-ref",
      target: { kind: "revision" as const, selector: { ref: "#0" } },
    };
    const first = await f.service.history(request);
    expect(first).toMatchObject({
      outcome: "served",
      value: { outcome: "unchanged", target: old, targetSequence: 0 },
    });
    expect(await f.service.history(request)).toEqual(first);
    expect(f.restoreAccepted).toHaveBeenCalledTimes(1);
    expect(f.annotations.operationReceipt("restore-ref")).toMatchObject({
      value: { target: old },
    });
  });

  it("returns a coded admission refusal with its own code and repair", async () => {
    const f = await fixture();
    const repair = { id: "restore-entity-name", params: { entity: "Todo", declaredName: "todo" } };
    f.restoreAccepted.mockRejectedValueOnce(
      Object.assign(new Error("KST_ENTITY_NAME_CASE_CHANGE: renamed"), {
        code: "KST_ENTITY_NAME_CASE_CHANGE",
        fault: "user",
        repair,
      }),
    );
    expect(
      await f.service.history({
        kind: "restore_revision",
        operationId: "restore-shape",
        target: { kind: "revision", selector: old },
      }),
    ).toEqual({
      revision: 2,
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_ENTITY_NAME_CASE_CHANGE",
          fault: "user",
          message: "KST_ENTITY_NAME_CASE_CHANGE: renamed",
          repair,
        },
      ],
    });
  });

  it("keeps a confirmation-required restore bound across restart and milestone changes", async () => {
    const f = await fixture();
    const created = f.annotations.mutate("create-hold", {
      kind: "create-milestone",
      title: "Release",
    }).value as { id: string };
    f.annotations.mutate("complete-hold", {
      kind: "complete-milestone",
      milestoneId: created.id,
      expectedVersion: 0,
      target: old,
    });
    await f.service.history({
      kind: "view_revision",
      operationId: "view-before-hold",
      target: { kind: "revision", selector: old },
    });
    const assessmentId = `aa2_b3:${"a".repeat(32)}` as const;
    const confirmation = { assessmentId, reasons: ["auth-effect"] as const };
    f.restoreAccepted.mockResolvedValueOnce({
      kind: "confirmation-required",
      confirmation,
    } as never);
    const request = {
      kind: "restore_revision" as const,
      operationId: "restore-hold",
      target: { kind: "milestone" as const, milestoneId: created.id },
      metadata: { title: "Restore release" },
    };
    expect(await f.service.history(request)).toMatchObject({
      outcome: "served",
      value: {
        outcome: "confirmation-required",
        target: old,
        confirmation,
      },
    });
    const resultId = hashCanonicalId(
      "history_",
      new TextEncoder().encode(JSON.stringify(["restore-hold", "result"])),
    );
    expect(f.annotations.operationReceipt(resultId)).toBeNull();
    expect(await f.service.currentSelection()).toMatchObject({ mode: "historical" });
    expect(f.activate).toHaveBeenCalledTimes(1);

    f.annotations.mutate("rename-after-hold", {
      kind: "edit-milestone",
      milestoneId: created.id,
      expectedVersion: 1,
      title: "Renamed",
    });
    const restarted = await createProjectHistoryService(f.input);
    expect(await restarted.history({ ...request, confirmation })).toMatchObject({
      outcome: "served",
      value: {
        outcome: "unchanged",
        target: old,
        accepted: latest,
      },
    });
    expect(f.restoreAccepted).toHaveBeenCalledTimes(2);
    expect(f.restoreAccepted).toHaveBeenLastCalledWith(
      expect.objectContaining({ value: expect.objectContaining(old) }),
      latest,
      expect.objectContaining({
        operationId: "restore-hold",
        confirmation,
        restoreProvenance: expect.objectContaining({ target: old, milestoneTitle: "Release" }),
      }),
    );
    expect(await restarted.currentSelection()).toMatchObject({ mode: "latest" });
  });

  it("fences late activation by generation and labels bounded historical bytes without rebasing source", async () => {
    const f = await fixture();
    await f.service.history({
      kind: "view_revision",
      operationId: "a",
      target: { kind: "revision", selector: old },
    });
    const first = await f.service.currentSelection();
    let finishActivation: (() => void) | undefined;
    f.activate.mockImplementationOnce(async ({ selection }) => {
      await new Promise<void>((resolve) => {
        finishActivation = resolve;
      });
      return {
        kind: "held",
        selection,
        reason: "incompatible",
        detail: "retained runtime differs",
      };
    });
    const returning = f.service.history({
      kind: "view_revision",
      operationId: "b",
      target: { kind: "latest" },
    });
    await vi.waitFor(() => expect(finishActivation).toBeDefined());
    expect(
      await f.service.history({ kind: "read_history", query: { kind: "status" } }),
    ).toMatchObject({ value: { selection: { mode: "latest", generation: 2 }, activation: null } });
    expect(f.service.viewing().activation).toBeNull();
    finishActivation!();
    await returning;
    const sideEffect = vi.fn(async () => undefined);
    expect(await f.service.runIfCurrent(first, sideEffect)).toEqual({ kind: "stale" });
    expect(sideEffect).not.toHaveBeenCalled();
    expect(
      await f.service.history({
        kind: "read_history",
        query: { kind: "source", selector: old, path: "src/App.tsx", offset: 6, limit: 3 },
      }),
    ).toEqual({
      revision: 2,
      outcome: "served",
      value: {
        basis: "retained-revision",
        selector: old,
        sequence: 0,
        path: "src/App.tsx",
        offset: 6,
        byteLength: 12,
        bytesBase64: Buffer.from("sou").toString("base64"),
        nextOffset: 9,
      },
    });
    expect(f.history.accepted()).toEqual(latest);
  });

  it("settles a lost restore response without undoing a later historical selection", async () => {
    const f = await fixture();
    const restored = selector(3);
    f.annotations.mutate("restore", {
      kind: "bind-restore",
      source: { kind: "revision", selector: old },
    });
    f.db
      .prepare("INSERT INTO accepted_entries VALUES (?,?,?)")
      .run(2, restored.acceptedRevisionId, restored.acceptedRecordId);
    f.annotations.insertAccepted(
      2,
      restored,
      {
        title: "Restored",
        description: null,
        milestoneId: null,
        titleSource: "supplied",
        titleFormatVersion: null,
      },
      { kind: "revision", target: old, operationId: "restore" },
      "agent",
    );
    const latestOperation = hashCanonicalId(
      "history_",
      new TextEncoder().encode(JSON.stringify(["restore", "latest"])),
    );
    f.annotations.mutate(latestOperation, { kind: "view-latest" });
    f.annotations.mutate("later-view", { kind: "view-revision", selector: old });
    const reopened = await createProjectHistoryService(f.input);
    expect(
      await reopened.history({
        kind: "restore_revision",
        operationId: "restore",
        target: { kind: "revision", selector: old },
      }),
    ).toMatchObject({
      outcome: "served",
      value: { outcome: "accepted", accepted: restored, delivery: UNKNOWN_RESTORE_DELIVERY_V1 },
    });
    expect(await reopened.currentSelection()).toMatchObject({
      mode: "historical",
      generation: 2,
      target: old,
    });
    expect(f.workspace.setHistoricalMode).toHaveBeenLastCalledWith(true);
    expect(f.activate).not.toHaveBeenCalled();
    expect(f.restoreAccepted).not.toHaveBeenCalled();
  });

  it("retries current pending delivery after acceptance survived a lost view operation", async () => {
    const f = await fixture();
    const restored = selector(3);
    await f.service.history({
      kind: "view_revision",
      operationId: "original-view",
      target: { kind: "revision", selector: old },
    });
    f.annotations.mutate("restore-pending", {
      kind: "bind-restore",
      source: { kind: "revision", selector: old },
    });
    f.db
      .prepare("INSERT INTO accepted_entries VALUES (?,?,?)")
      .run(2, restored.acceptedRevisionId, restored.acceptedRecordId);
    f.annotations.insertAccepted(
      2,
      restored,
      {
        title: "Restored",
        description: null,
        milestoneId: null,
        titleSource: "supplied",
        titleFormatVersion: null,
      },
      { kind: "revision", target: old, operationId: "restore-pending" },
      "agent",
    );
    f.setCurrentAccepted(restored);
    const observed = {
      sourceSynchronization: { kind: "synchronized" as const },
      application: { kind: "active" as const },
      servedPromotion: { kind: "served" as const },
    };
    f.retryRestoreDelivery.mockResolvedValueOnce(observed);
    const reopened = await createProjectHistoryService(f.input);
    const request = {
      kind: "restore_revision" as const,
      operationId: "restore-pending",
      target: { kind: "revision" as const, selector: old },
    };
    const first = await reopened.history(request);
    expect(first).toMatchObject({
      outcome: "served",
      value: { outcome: "accepted", accepted: restored, delivery: observed },
    });
    expect(await reopened.currentSelection()).toMatchObject({ mode: "latest", generation: 2 });
    expect(f.retryRestoreDelivery).toHaveBeenCalledExactlyOnceWith(restored);
    expect(f.workspace.setHistoricalMode).toHaveBeenLastCalledWith(false);
    expect(await reopened.history(request)).toEqual(first);
    expect(f.retryRestoreDelivery).toHaveBeenCalledTimes(1);
    expect(f.restoreAccepted).not.toHaveBeenCalled();
  });

  it("does not create a late view-latest operation over a newer explicit selection", async () => {
    const f = await fixture();
    const restored = selector(3);
    await f.service.history({
      kind: "view_revision",
      operationId: "original-view",
      target: { kind: "revision", selector: old },
    });
    f.annotations.mutate("restore-pending", {
      kind: "bind-restore",
      source: { kind: "revision", selector: old },
    });
    f.db
      .prepare("INSERT INTO accepted_entries VALUES (?,?,?)")
      .run(2, restored.acceptedRevisionId, restored.acceptedRecordId);
    f.annotations.insertAccepted(
      2,
      restored,
      {
        title: "Restored",
        description: null,
        milestoneId: null,
        titleSource: "supplied",
        titleFormatVersion: null,
      },
      { kind: "revision", target: old, operationId: "restore-pending" },
      "agent",
    );
    f.setCurrentAccepted(restored);
    f.annotations.mutate("later-view", { kind: "view-revision", selector: latest });
    const reopened = await createProjectHistoryService(f.input);
    expect(
      await reopened.history({
        kind: "restore_revision",
        operationId: "restore-pending",
        target: { kind: "revision", selector: old },
      }),
    ).toMatchObject({
      outcome: "served",
      value: {
        outcome: "accepted",
        accepted: restored,
        delivery: UNKNOWN_RESTORE_DELIVERY_V1,
      },
    });
    expect(await reopened.currentSelection()).toMatchObject({
      mode: "historical",
      generation: 2,
      target: latest,
    });
    const latestOperation = hashCanonicalId(
      "history_",
      new TextEncoder().encode(JSON.stringify(["restore-pending", "latest"])),
    );
    expect(f.annotations.operationReceipt(latestOperation)).toBeNull();
    expect(f.retryRestoreDelivery).not.toHaveBeenCalled();
    expect(f.restoreAccepted).not.toHaveBeenCalled();
  });
});

describe("history-sourced restore through the history coordinator", () => {
  const restored = selector(3);
  const head = {
    sessionId: "test",
    walEpoch: "test",
    seq: 2,
    projectId: `npr2_b3:${"3".repeat(32)}`,
  };
  const delivered = {
    sourceSynchronization: { kind: "not-applicable" as const },
    application: { kind: "active" as const, acceptedHead: head },
    servedPromotion: { kind: "served" as const, acceptedHead: head },
  };
  const observed = {
    sourceSynchronization: { kind: "not-applicable" },
    application: { kind: "active" },
    servedPromotion: { kind: "served" },
  };
  const recordRestore = (f: Awaited<ReturnType<typeof fixture>>, operationId: string) => {
    f.db
      .prepare("INSERT INTO accepted_entries VALUES (?,?,?)")
      .run(2, restored.acceptedRevisionId, restored.acceptedRecordId);
    f.annotations.insertAccepted(
      2,
      restored,
      {
        title: "Restored",
        description: null,
        milestoneId: null,
        titleSource: "supplied",
        titleFormatVersion: null,
      },
      { kind: "revision", target: old, operationId },
      "agent",
    );
    f.setCurrentAccepted(restored);
  };

  it("re-accepts the target without a folder check and records a not-applicable delivery", async () => {
    const f = await fixture();
    const source = {
      revision: 1,
      files: [
        { path: "src/App.tsx", kind: "module", bytes: new TextEncoder().encode("older source") },
      ],
    };
    // The restore names the target's source with the latest dependency files (none here).
    const sourceManifestId = (
      await buildCanonicalProjectSource({ ...source, dependencies: [] } as never)
    ).manifest.manifestId;
    const target = {
      ...old,
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      sourceManifestId,
      projectAssetManifestId: "old-assets",
    };
    f.load.mockImplementation(async () => ({
      kind: "loaded",
      value: target as never,
      material: { normalized: { material: [], nodes: [] }, source, assets: { assets: [] } },
    }));
    const assess = vi.fn(async () => ({
      kind: "ready" as const,
      candidate: { occurrence: target },
    }));
    const commit = vi.fn(async () => {
      recordRestore(f, "history-restore");
      return {
        kind: "accepted" as const,
        accepted: { ...restored, head },
      };
    });
    const onAccepted = vi.fn(async () => delivered);
    const configuredHistory = {
      ...f.history,
      // The delivery retry reads the pending state when a delivery settles; nothing is pending here.
      deliveryStatus: () => ({ kind: "none" as const }),
      accepted: () => ({
        ...f.history.accepted()!,
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      }),
    };
    const workspace = createHistoryWorkspaceCoordinator({
      history: configuredHistory,
      acceptedDelivery: {
        onAccepted: onAccepted as never,
        projectRoot: "/project",
        restore: {
          host: {
            acceptedSnapshot: () => ({ accepted: f.history.accepted() }),
            authoring: { assess, commit },
          } as never,
          derivationContext: async () =>
            ({ admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1 }) as never,
        },
      },
    });
    await workspace.enterAgentWriter(async () => undefined);
    const service = await createProjectHistoryService({
      ...f.input,
      history: configuredHistory,
      workspace,
    });
    await service.history({
      kind: "view_revision",
      operationId: "view-old",
      target: { kind: "revision", selector: old },
    });
    const request = {
      kind: "restore_revision" as const,
      operationId: "history-restore",
      target: { kind: "revision" as const, selector: old },
      expectedLatest: latest,
    };
    const result = await service.history(request);
    expect(result).toMatchObject({
      outcome: "served",
      value: { outcome: "accepted", target: old, accepted: restored, delivery: observed },
    });
    expect(commit).toHaveBeenCalledOnce();
    expect(onAccepted).toHaveBeenCalledExactlyOnceWith({ ...restored, head });
    expect(await service.currentSelection()).toMatchObject({ mode: "latest" });
    expect(projectBrowserHistoryResultV1(request, result)).toMatchObject({
      outcome: "served",
      value: { kind: "restore", delivery: observed },
    });
    expect(await service.history(request)).toEqual(result);
    expect(commit).toHaveBeenCalledOnce();
    expect(onAccepted).toHaveBeenCalledOnce();
  });
});
