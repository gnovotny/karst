import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ProjectLifecycleKernel,
  type ProjectLeaseBindingV1,
  type ProjectLifecycleRecordV2,
  type ProjectLifecycleStore,
  type ProjectRuntimeProfileAdapter,
} from "../src/project-lifecycle.js";
import { ProjectDatabaseCleanupRefusal } from "../src/project-database-cleanup.js";

const mocks = vi.hoisted(() => ({
  database: {
    list: vi.fn(),
    inspect: vi.fn(),
    completed: vi.fn(),
    cleanup: vi.fn(),
    dropRemoved: vi.fn(),
    pendingRemoved: vi.fn(),
  },
}));

vi.mock("@karst/app-host/project-database", () => ({
  createProjectServiceShapeDatabaseCleanupBinding: () => mocks.database,
}));
vi.mock("../src/local-process-manifest.js", () => ({
  ownLocalProcessManifest: (value: unknown) => value,
}));
vi.mock("../src/production-host-activation.js", () => ({
  publishedEntitiesFromPublication: (publication: { readonly entities: readonly unknown[] }) =>
    publication.entities,
}));

import {
  createRuntimeDatabaseCleanup,
  createRuntimeDatabaseCleanupInspection,
} from "../src/project-database-cleanup-runtime.js";

const plan = Object.freeze({
  revision: 1 as const,
  cleanupId: "drop-note",
  entity: "Task",
  scope: "columns" as const,
  columns: Object.freeze([Object.freeze({ field: "note", physical: "note" })]),
});

function lifecycleRevision(
  revision: "a" | "b",
  fields: Readonly<Record<string, unknown>>,
  root = "/project",
  lease: ProjectLeaseBindingV1 = Object.freeze({
    root,
    socketPath: `${root}/.karst/control.sock`,
    dev: 1,
    ino: 2,
    ownershipToken: "lease-token",
  }),
) {
  const acceptedRevisionId = `revision-${revision}`;
  const acceptedRecordId = `record-${revision}`;
  const acceptedVersionId = `version-${revision}`;
  const publicationRef = `publication-${revision}`;
  return {
    active: Object.freeze({
      publication: Object.freeze({
        acceptedHead: Object.freeze({
          sessionId: "session",
          walEpoch: "epoch",
          seq: revision === "a" ? 1 : 2,
          projectId: "project",
        }),
        acceptedRevisionId,
        acceptedRecordId,
        acceptedVersionId,
        publicationRef,
      }),
      manifest: Object.freeze({
        adapter: "test",
        projectRoot: root,
        lease,
        generation: revision === "a" ? 1 : 2,
        acceptedHead: Object.freeze({
          sessionId: "session",
          walEpoch: "epoch",
          seq: revision === "a" ? 1 : 2,
          projectId: "project",
        }),
        acceptedRevisionId,
        acceptedRecordId,
        acceptedVersionId,
        publicationRef,
        manifestDigest: `manifest-${revision}`,
        ownedResourceIds: Object.freeze([]),
        resources: Object.freeze({
          database: Object.freeze({
            kind: "borrowed-pglite",
            projectInstanceId: "project-instance",
            resourceManifestDigest: "database-manifest",
          }),
        }),
      }),
      readiness: Object.freeze({
        adapter: "test",
        projectRoot: root,
        lease,
        generation: revision === "a" ? 1 : 2,
        acceptedHead: Object.freeze({
          sessionId: "session",
          walEpoch: "epoch",
          seq: revision === "a" ? 1 : 2,
          projectId: "project",
        }),
        acceptedRevisionId,
        acceptedRecordId,
        acceptedVersionId,
        publicationRef,
        manifestDigest: `manifest-${revision}`,
        evidence: Object.freeze({}),
      }),
    }),
    publication: Object.freeze({
      receipt: Object.freeze({ versionId: acceptedVersionId, publicationRef, acceptedRevisionId }),
      entities: Object.freeze([Object.freeze({ name: "Task", fields })]),
    }),
  };
}

function fullyServedStatus(seq = 1) {
  const head = Object.freeze({
    sessionId: "cleanup-session",
    walEpoch: "cleanup-epoch",
    seq,
    projectId: `npr2_b3:${"a".repeat(32)}`,
  });
  const acceptedRevisionId = `apr2_b3:${"b".repeat(32)}` as const;
  const acceptedRecordId = `aprr3_b3:${"c".repeat(32)}` as const;
  const publicationRef = `pp1_b3:${"d".repeat(32)}` as const;
  const versionId = `b3:${"e".repeat(32)}` as const;
  return Object.freeze({
    session: Object.freeze({ kind: "accepted" as const, head }),
    sourceSynchronization: Object.freeze({
      kind: "synchronized" as const,
      acceptedHead: head,
      generation: seq + 1,
      contentId: `b3:${"f".repeat(32)}`,
      sourceCount: 3,
    }),
    correspondence: "synchronized" as const,
    bindingPhase: "synced" as const,
    confirmation: Object.freeze({ kind: "none" as const }),
    delivery: Object.freeze({
      kind: "served" as const,
      acceptedRevisionId,
      acceptedRecordId,
      acceptedHead: head,
    }),
    application: Object.freeze({
      kind: "active" as const,
      acceptedRevisionId,
      acceptedRecordId,
      acceptedHead: head,
      publicationRef,
      versionId,
      lifecycleGeneration: seq,
      manifestDigest: `b3:${"1".repeat(32)}` as const,
      endpoint: Object.freeze({ host: "127.0.0.1" as const, port: 30_000 + seq }),
    }),
    promotion: Object.freeze({
      kind: "served" as const,
      availability: "active" as const,
      acceptedRevisionId,
      acceptedRecordId,
      acceptedHead: head,
      publicationRef,
      versionId,
      clientImageId: `b3:${"2".repeat(32)}` as const,
      promotionCursor: Object.freeze({ epoch: "cleanup-promotion", seq }),
    }),
  });
}

function inspectedBasis(status: ReturnType<typeof fullyServedStatus>) {
  return Object.freeze({
    kind: "inspected" as const,
    acceptedHead: status.session.head,
    basis: Object.freeze({
      projectRoot: "/project",
      database: Object.freeze({ kind: "pglite" as const, identity: "owned-database" }),
      acceptedRevisionId: status.application.acceptedRevisionId,
      acceptedRecordId: status.application.acceptedRecordId,
      activeVersionId: status.application.versionId,
      activeManifestDigest: status.application.manifestDigest,
      workspaceRevision: "workspace-revision",
    }),
  });
}

describe("runtime project database cleanup inspection", () => {
  it("does not let ordinary status hold the authoring settle queue", async () => {
    let releaseRefresh = (): void => undefined;
    const refreshHeld = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    let tail: Promise<void> = Promise.resolve();
    const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
      const result = tail.then(operation);
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    };
    const cached = Object.freeze({ plans: null, operation: null });
    let refreshes = 0;
    const inspection = createRuntimeDatabaseCleanupInspection({
      status: () => cached,
      refresh: () =>
        serialize(async () => {
          refreshes += 1;
          await refreshHeld;
          return inspectedBasis(fullyServedStatus());
        }),
    });

    await inspection.forProjectStatus(fullyServedStatus());
    const nextAcceptance = serialize(async () => "accepted" as const);
    const acceptedBeforeDeadline = await Promise.race([
      nextAcceptance.then(() => true),
      new Promise<false>((resolve) => setImmediate(() => resolve(false))),
    ]);
    releaseRefresh();

    expect(acceptedBeforeDeadline).toBe(true);
    expect(await nextAcceptance).toBe("accepted");
    expect(refreshes).toBe(0);
  });

  it("keeps explicit cleanup inspection waiting while ordinary status stays nonblocking", async () => {
    let refreshes = 0;
    let completed = 0;
    const releases: (() => void)[] = [];
    const cached = Object.freeze({ plans: Object.freeze([]), operation: null });
    const inspection = createRuntimeDatabaseCleanupInspection({
      status: () => cached,
      refresh: async () => {
        refreshes += 1;
        await new Promise<void>((resolve) => {
          releases.push(resolve);
        });
        completed += 1;
        return inspectedBasis(fullyServedStatus());
      },
    });

    let explicitSettled = false;
    const explicit = inspection.inspect().then((status) => {
      explicitSettled = true;
      return status;
    });
    const served = inspection.forProjectStatus(fullyServedStatus());
    expect(refreshes).toBe(1);
    await Promise.resolve();
    expect(explicitSettled).toBe(false);
    expect(await served).toBe(cached);

    releases.shift()!();
    expect(await explicit).toBe(cached);

    expect(await inspection.forProjectStatus(fullyServedStatus())).toBe(cached);
    expect(refreshes).toBe(1);
    expect(completed).toBe(1);
  });

  it("joins concurrent explicit cleanup inspections", async () => {
    let refreshes = 0;
    let completed = 0;
    const releases: (() => void)[] = [];
    const cached = Object.freeze({ plans: Object.freeze([]), operation: null });
    const inspection = createRuntimeDatabaseCleanupInspection({
      status: () => cached,
      refresh: async () => {
        refreshes += 1;
        await new Promise<void>((resolve) => {
          releases.push(resolve);
        });
        completed += 1;
        return inspectedBasis(fullyServedStatus());
      },
    });

    const first = inspection.inspect();
    const second = inspection.inspect();
    expect(refreshes).toBe(1);
    releases.shift()!();
    expect(await Promise.all([first, second])).toEqual([cached, cached]);
    expect(completed).toBe(1);
  });

  it("retries explicit cleanup inspection after skipped or refused work", async () => {
    let refreshes = 0;
    let settled = 0;
    const cached = Object.freeze({ plans: Object.freeze([]), operation: null });
    const stable = fullyServedStatus();
    const inspection = createRuntimeDatabaseCleanupInspection({
      status: () => cached,
      refresh: async () => {
        refreshes += 1;
        if (refreshes === 1) {
          settled += 1;
          return Object.freeze({ kind: "not-inspected" as const });
        }
        if (refreshes === 2) {
          settled += 1;
          throw new ProjectDatabaseCleanupRefusal("not-eligible", "lifecycle changed");
        }
        settled += 1;
        return inspectedBasis(stable);
      },
    });

    expect(await inspection.inspect()).toBe(cached);
    expect(settled).toBe(1);
    expect(await inspection.inspect()).toBe(cached);
    expect(settled).toBe(2);
    expect(await inspection.inspect()).toBe(cached);
    expect(settled).toBe(3);
    expect(await inspection.forProjectStatus(stable)).toBe(cached);
    expect(refreshes).toBe(3);
  });
});

describe("runtime database cleanup production wiring", () => {
  it("holds a preview that names a retiring revision requiring the column", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-cleanup-runtime-"));
    try {
      const current = lifecycleRevision("b", Object.freeze({ title: Object.freeze({}) }));
      const retiring = lifecycleRevision(
        "a",
        Object.freeze({
          title: Object.freeze({}),
          note: Object.freeze({}),
        }),
      );
      mocks.database.list.mockResolvedValue([plan]);
      mocks.database.inspect.mockResolvedValue(plan);
      mocks.database.cleanup.mockRejectedValue(new Error("cleanup must not run"));
      const publications = new Map([
        [current.active.publication.acceptedRevisionId, current.publication],
        [retiring.active.publication.acceptedRevisionId, retiring.publication],
      ]);
      const cleanup = createRuntimeDatabaseCleanup({
        project: {
          root,
          karstDirectory: join(root, ".karst"),
          configuration: { data: { database: { kind: "pglite" } } },
        } as never,
        servedPublication: () => current.publication as never,
        publicationAt: async ({ acceptedRevisionId }) =>
          publications.get(acceptedRevisionId) as never,
        host: {
          settleDecision: (operation) =>
            operation(
              Object.freeze({
                accepted: Object.freeze({
                  acceptedRevisionId: current.active.publication.acceptedRevisionId,
                  acceptedRecordId: current.active.publication.acceptedRecordId,
                }),
                head: current.active.publication.acceptedHead,
              }) as never,
            ),
        },
        lifecycle: {
          withDatabaseCleanup: (operation) =>
            operation(
              Object.freeze({
                active: current.active,
                retiring: retiring.active,
              }) as never,
            ),
          withDatabasePort: (operation) => operation(Object.freeze({}) as never),
        },
        savedWorkspace: () => Object.freeze({ revision: 1 }),
      });

      const requested = await cleanup.request(plan.cleanupId);

      expect(requested).toMatchObject({
        outcome: "confirmation-required",
        preview: { blockingRevisions: ["revision-a"] },
      });
      expect(await cleanup.confirm(requested.operationId!)).toMatchObject({
        outcome: "not-eligible",
        preview: { blockingRevisions: ["revision-a"] },
      });
      expect(mocks.database.cleanup).not.toHaveBeenCalled();

      // A retained entity's plan is blocked by a revision that declares the entity.
      const entityPlan = Object.freeze({
        ...plan,
        cleanupId: "drop-task",
        scope: "entity" as const,
        columns: Object.freeze([Object.freeze({ field: "title", physical: "title" })]),
      });
      mocks.database.list.mockResolvedValue([entityPlan]);
      mocks.database.inspect.mockResolvedValue(entityPlan);
      expect(await cleanup.request(entityPlan.cleanupId)).toMatchObject({
        outcome: "confirmation-required",
        preview: {
          blockingRevisions: ["revision-b", "revision-a"],
          dataLossWarning: expect.stringContaining("the table and every row"),
        },
      });
      // Removed data waits for the retiring revision to drain.
      mocks.database.dropRemoved.mockRejectedValue(new Error("drop must not run"));
      mocks.database.pendingRemoved.mockResolvedValue([]);
      expect(await cleanup.dropRemoved()).toEqual({ kind: "not-drained" });
      expect(mocks.database.dropRemoved).not.toHaveBeenCalled();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("permits cleanup after the lifecycle proves a recorded retiring process absent", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-cleanup-runtime-"));
    try {
      const lease: ProjectLeaseBindingV1 = Object.freeze({
        root,
        socketPath: join(root, ".karst", "control.sock"),
        dev: 1,
        ino: 2,
        ownershipToken: "lease-token",
      });
      const current = lifecycleRevision(
        "b",
        Object.freeze({ title: Object.freeze({}) }),
        root,
        lease,
      );
      const retiring = lifecycleRevision(
        "a",
        Object.freeze({
          title: Object.freeze({}),
          note: Object.freeze({}),
        }),
        root,
        lease,
      );
      const record: ProjectLifecycleRecordV2 = Object.freeze({
        format: 2,
        projectRoot: root,
        lease,
        generation: 3,
        phase: Object.freeze({ kind: "active", active: current.active, retiring: retiring.active }),
      });
      const store: ProjectLifecycleStore = {
        serializationKey: `cleanup-runtime-${root}`,
        read: async () => record,
        write: async () => "generation-mismatch",
      };
      const adapter: ProjectRuntimeProfileAdapter = {
        kind: "test",
        proveCompleteAbsence: async () => false,
        prepareCandidate: async () => {
          throw new Error("not used");
        },
        startAndProveReady: async () => {
          throw new Error("not used");
        },
        validateManifest: async () => undefined,
        validateReadiness: async () => undefined,
        validatePublication: async () => undefined,
        observe: async (manifest) => (manifest === retiring.active.manifest ? "absent" : "ready"),
        cleanupCandidate: async () => undefined,
        stop: async () => {
          throw new Error("cleanup must not stop applications");
        },
      };
      const lifecycle = new ProjectLifecycleKernel({
        projectRoot: root,
        lease,
        verifyLease: async () => undefined,
        store,
        adapter,
      });
      mocks.database.list.mockResolvedValue([plan]);
      mocks.database.inspect.mockResolvedValue(plan);
      mocks.database.cleanup.mockResolvedValue("completed");
      const publications = new Map([
        [current.active.publication.acceptedRevisionId, current.publication],
        [retiring.active.publication.acceptedRevisionId, retiring.publication],
      ]);
      const cleanup = createRuntimeDatabaseCleanup({
        removedData: "delete",
        project: {
          root,
          karstDirectory: join(root, ".karst"),
          configuration: { data: { database: { kind: "pglite" } } },
        } as never,
        servedPublication: () => current.publication as never,
        publicationAt: async ({ acceptedRevisionId }) =>
          publications.get(acceptedRevisionId) as never,
        host: {
          settleDecision: (operation) =>
            operation(
              Object.freeze({
                accepted: Object.freeze({
                  acceptedRevisionId: current.active.publication.acceptedRevisionId,
                  acceptedRecordId: current.active.publication.acceptedRecordId,
                }),
                head: current.active.publication.acceptedHead,
              }) as never,
            ),
        },
        lifecycle: {
          withDatabaseCleanup: (operation) => lifecycle.withDatabaseCleanup(operation),
          withDatabasePort: (operation) => operation(Object.freeze({}) as never),
        },
        savedWorkspace: () => Object.freeze({ revision: 1 }),
      });

      const requested = await cleanup.request(plan.cleanupId);
      expect(requested).toMatchObject({
        outcome: "confirmation-required",
        preview: { blockingRevisions: [] },
      });
      expect(await cleanup.confirm(requested.operationId!)).toMatchObject({ outcome: "completed" });
      expect(mocks.database.cleanup).toHaveBeenCalledOnce();
      // The retiring process is absent, so removed data drops.
      mocks.database.dropRemoved.mockResolvedValue({ entities: ["Todo"], columns: [], kept: [] });
      expect(await cleanup.dropRemoved()).toEqual({
        kind: "dropped",
        dropped: { entities: ["Todo"], columns: [], kept: [] },
      });
      expect(mocks.database.dropRemoved).toHaveBeenCalledWith("delete");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
