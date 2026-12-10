import { describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectActivityEventV1 } from "../src/activity.js";
import {
  createFsProjectDatabaseCleanupHoldStore,
  createProjectDatabaseCleanup,
  ProjectDatabaseCleanupRefusal,
  type ProjectDatabaseCleanupContext,
  type ProjectDatabaseCleanupHold,
} from "../src/project-database-cleanup.js";

function fixture() {
  let held: ProjectDatabaseCleanupHold | null = null;
  let phase: "pending" | "invalidated" | "completed" = "pending";
  let revision = "revision-B";
  let blockers: readonly string[] = [];
  let drops = 0;
  let drained = true;
  const removedDrops: ("retain" | "delete")[] = [];
  let kept: readonly { readonly entity: string; readonly referencedBy: readonly string[] }[] = [];
  let pending: readonly { readonly entity: string; readonly field: string }[] = [];
  let afterCommit: (() => void) | undefined;
  let revalidate: (() => void) | undefined;
  let waitForLock: Promise<void> = Promise.resolve();
  let lockRequested!: () => void;
  const requested = new Promise<void>((resolve) => {
    lockRequested = resolve;
  });
  const plan = Object.freeze({
    revision: 1 as const,
    cleanupId: "drop-note",
    entity: "Task",
    scope: "columns" as const,
    columns: Object.freeze([Object.freeze({ field: "note", physical: "note" })]),
  });
  const context = (): ProjectDatabaseCleanupContext => ({
    acceptedHead: Object.freeze({
      sessionId: "cleanup-session",
      walEpoch: "cleanup-epoch",
      seq: 2,
      projectId: "cleanup-project",
    }),
    basis: {
      projectRoot: "/project",
      database: { kind: "pglite", identity: "owned-database" },
      acceptedRevisionId: revision,
      acceptedRecordId: `${revision}-record`,
      activeVersionId: `${revision}-version`,
      activeManifestDigest: `${revision}-manifest`,
      workspaceRevision: `${revision}-workspace`,
    },
    blockingRevisions: () => blockers,
    drained,
    database: {
      dropRemoved: async (removedData) => {
        removedDrops.push(removedData);
        return Object.freeze({
          entities: Object.freeze(["Todo"]),
          columns: Object.freeze([]),
          kept,
        });
      },
      pendingRemoved: async () => pending,
      // A retained-again column makes the plan disappear without completing it.
      list: async () => (phase === "pending" ? [plan] : []),
      inspect: async (id) => (id === plan.cleanupId && phase === "pending" ? plan : null),
      completed: async () => phase === "completed",
      planRows: async () => {
        throw new Error("no row plans in this fixture");
      },
      cleanup: async () => {
        lockRequested();
        await waitForLock;
        revalidate?.();
        drops += 1;
        phase = "completed";
        afterCommit?.();
        return "completed" as const;
      },
    },
  });
  const dependencies = {
    store: {
      read: async () => held,
      replace: async (value: ProjectDatabaseCleanupHold) => {
        held = value;
      },
    },
    withCurrentDatabase: <T>(operation: (value: ProjectDatabaseCleanupContext) => Promise<T>) =>
      operation(context()),
    mintToken: () => "test-token",
  };
  const owner = createProjectDatabaseCleanup(dependencies);
  return {
    owner,
    dependencies,
    requested,
    drops: () => drops,
    removedDrops,
    setDrained: (value: boolean) => {
      drained = value;
    },
    setKept: (value: typeof kept) => {
      kept = value;
    },
    setPending: (value: typeof pending) => {
      pending = value;
    },
    setRevision: (value: string) => {
      revision = value;
    },
    setBlockers: (value: readonly string[]) => {
      blockers = value;
    },
    invalidate: () => {
      phase = "invalidated";
    },
    loseReply: () => {
      afterCommit = () => {
        throw new Error("lost reply");
      };
    },
    staleAfterLock: () => {
      revalidate = () => {
        throw new ProjectDatabaseCleanupRefusal(
          "stale",
          "Saved files changed while cleanup waited.",
        );
      };
    },
    holdLock: () => {
      let release!: () => void;
      waitForLock = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
  };
}

describe("confirmed project database cleanup", () => {
  it("holds an exact preview without deleting and refuses unknown confirmation", async () => {
    const f = fixture();
    expect(await f.owner.confirm("not-held")).toMatchObject({ outcome: "refused" });
    const request = await f.owner.request("drop-note");
    expect(request).toMatchObject({
      outcome: "confirmation-required",
      preview: {
        projectRoot: "/project",
        plan: { columns: [{ field: "note", physical: "note" }] },
      },
    });
    expect(await f.owner.request("drop-note")).toEqual(request);
    expect(f.drops()).toBe(0);
    expect(await f.owner.confirm(request.operationId!)).toMatchObject({ outcome: "completed" });
    expect(await f.owner.confirm(request.operationId!)).toMatchObject({ outcome: "completed" });
    expect(f.drops()).toBe(1);
  });

  it.each(["revision", "plan"])("invalidates consent after a %s change", async (axis) => {
    const f = fixture();
    const request = await f.owner.request("drop-note");
    if (axis === "revision") f.setRevision("revision-C");
    else f.invalidate();
    expect(await f.owner.confirm(request.operationId!)).toMatchObject({ outcome: "stale" });
    expect(f.drops()).toBe(0);
  });

  it("does not retire or wait for an old revision to become eligible", async () => {
    const f = fixture();
    f.setBlockers(["old-revision-A"]);
    const request = await f.owner.request("drop-note");
    expect(await f.owner.confirm(request.operationId!)).toMatchObject({ outcome: "not-eligible" });
    expect(f.drops()).toBe(0);
    f.setBlockers([]);
    const fresh = await f.owner.request("drop-note");
    expect(fresh.operationId).not.toBe(request.operationId);
    expect(await f.owner.confirm(fresh.operationId!)).toMatchObject({ outcome: "completed" });
  });

  it("queues behind a database lock and exposes waiting without a busy refusal", async () => {
    const f = fixture();
    const release = f.holdLock();
    const request = await f.owner.request("drop-note");
    const completion = f.owner.confirm(request.operationId!);
    await f.requested;
    expect(f.owner.status().operation).toMatchObject({ outcome: "waiting" });
    expect(f.drops()).toBe(0);
    release();
    expect(await completion).toMatchObject({ outcome: "completed" });
    expect(f.drops()).toBe(1);
  });

  it("records a post-lock workspace refusal as stale and consumes the old consent", async () => {
    const f = fixture();
    const release = f.holdLock();
    const request = await f.owner.request("drop-note");
    const completion = f.owner.confirm(request.operationId!);
    await f.requested;
    f.staleAfterLock();
    release();
    expect(await completion).toMatchObject({ outcome: "stale" });
    expect(f.owner.status().operation).toMatchObject({ outcome: "stale" });
    expect(await f.owner.confirm(request.operationId!)).toMatchObject({ outcome: "stale" });
    expect(f.drops()).toBe(0);
    const reopened = createProjectDatabaseCleanup(f.dependencies);
    await reopened.recover();
    expect(await reopened.confirm(request.operationId!)).toMatchObject({ outcome: "stale" });
  });

  it("does not queue inspection behind confirmation before waiting is recorded", async () => {
    const f = fixture();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let fenceHeld = false;
    const owner = createProjectDatabaseCleanup({
      ...f.dependencies,
      withCurrentDatabase: async (operation) => {
        if (fenceHeld) await held;
        return f.dependencies.withCurrentDatabase(operation);
      },
    });
    const request = await owner.request("drop-note");
    fenceHeld = true;
    const completion = owner.confirm(request.operationId!);
    // refresh must resolve without waiting for this confirmation's fence.
    expect(await owner.refresh()).toEqual({ kind: "not-inspected" });
    expect(owner.status().operation).toMatchObject({ outcome: "confirmation-required" });
    release();
    expect(await completion).toMatchObject({ outcome: "completed" });
  });

  it("reports the exact basis inspected by a refresh", async () => {
    const f = fixture();
    expect(await f.owner.refresh()).toMatchObject({
      kind: "inspected",
      acceptedHead: {
        sessionId: "cleanup-session",
        walEpoch: "cleanup-epoch",
        seq: 2,
        projectId: "cleanup-project",
      },
      basis: {
        acceptedRevisionId: "revision-B",
        acceptedRecordId: "revision-B-record",
        activeVersionId: "revision-B-version",
        activeManifestDigest: "revision-B-manifest",
      },
    });
  });

  it("resolves a committed lost reply after restart without repeating the drop", async () => {
    const f = fixture();
    f.loseReply();
    const request = await f.owner.request("drop-note");
    expect(await f.owner.confirm(request.operationId!)).toMatchObject({ outcome: "unknown" });
    const reopened = createProjectDatabaseCleanup(f.dependencies);
    await reopened.recover();
    expect(await reopened.request("another-plan")).toMatchObject({ outcome: "refused" });
    expect(await reopened.confirm(request.operationId!)).toMatchObject({ outcome: "completed" });
    expect(f.drops()).toBe(1);
  });

  it("retains an exact human confirmation across opening the filesystem store again", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-cleanup-confirmation-"));
    try {
      const f = fixture();
      const dependencies = {
        ...f.dependencies,
        store: createFsProjectDatabaseCleanupHoldStore(root),
      };
      const owner = createProjectDatabaseCleanup(dependencies);
      const request = await owner.request("drop-note");
      const reopened = createProjectDatabaseCleanup({
        ...dependencies,
        store: createFsProjectDatabaseCleanupHoldStore(root),
      });
      await reopened.recover();
      expect(reopened.status().operation).toEqual(request);
      expect(await reopened.confirm(request.operationId!)).toMatchObject({ outcome: "completed" });
      expect(f.drops()).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reports each durable hold transition as activity, once", async () => {
    const f = fixture();
    const events: ProjectActivityEventV1[] = [];
    const owner = createProjectDatabaseCleanup({
      ...f.dependencies,
      emit: (event) => {
        events.push(event);
      },
    });
    const request = await owner.request("drop-note");
    expect(events).toEqual([
      {
        kind: "confirmation-required",
        source: "database-cleanup",
        operationId: request.operationId,
      },
    ]);
    // The identical request returns the retained hold, so nothing new is reported.
    expect(await owner.request("drop-note")).toEqual(request);
    expect(events).toHaveLength(1);
    // A call that waits for the person's answer claims the same hold: nothing new to report.
    const claimed = await owner.claim(request.operationId!);
    expect(claimed).toHaveProperty("answer");
    expect(events).toHaveLength(1);
    expect(await owner.confirm(request.operationId!)).toMatchObject({ outcome: "completed" });
    // The interim `waiting` save is not a settlement and reports nothing.
    expect(events).toEqual([
      events[0],
      {
        kind: "confirmation-resolved",
        source: "database-cleanup",
        operationId: request.operationId,
        resolution: "confirmed",
      },
    ]);

    // A hold that ends without a deletion is cleared, not confirmed.
    const blocked = fixture();
    blocked.setBlockers(["old-revision-A"]);
    const blockedEvents: ProjectActivityEventV1[] = [];
    const blockedOwner = createProjectDatabaseCleanup({
      ...blocked.dependencies,
      emit: (event) => {
        blockedEvents.push(event);
      },
    });
    const held = await blockedOwner.request("drop-note");
    expect(await blockedOwner.confirm(held.operationId!)).toMatchObject({
      outcome: "not-eligible",
    });
    expect(blockedEvents.at(-1)).toEqual({
      kind: "confirmation-resolved",
      source: "database-cleanup",
      operationId: held.operationId,
      resolution: "cleared",
    });
    expect(blocked.drops()).toBe(0);
  });

  it("drops removed data only once the predecessor drained, under the configured mode", async () => {
    const f = fixture();
    const events: ProjectActivityEventV1[] = [];
    const owner = createProjectDatabaseCleanup({
      ...f.dependencies,
      removedData: "delete",
      emit: (event) => {
        events.push(event);
      },
    });
    f.setDrained(false);
    expect(await owner.dropRemoved()).toEqual({ kind: "not-drained" });
    expect(f.removedDrops).toEqual([]);
    f.setDrained(true);
    expect(await owner.dropRemoved()).toEqual({
      kind: "dropped",
      dropped: { entities: ["Todo"], columns: [], kept: [] },
    });
    expect(f.removedDrops).toEqual(["delete"]);
    expect(owner.status().plans).toEqual([expect.objectContaining({ cleanupId: "drop-note" })]);
    expect(events).toEqual([
      expect.objectContaining({
        kind: "note",
        component: "database-cleanup",
        level: "info",
        message: "deleted removed data: entity Todo",
      }),
    ]);
    // Without a configured mode, only confirmed removals go: the database is told "retain".
    expect(await f.owner.dropRemoved()).toMatchObject({ kind: "dropped" });
    expect(f.removedDrops).toEqual(["delete", "retain"]);
    // No accepted application to fence against: nothing runs, and a later call drops.
    const idle = createProjectDatabaseCleanup({
      ...f.dependencies,
      withCurrentDatabase: async () => {
        throw new ProjectDatabaseCleanupRefusal(
          "not-eligible",
          "No accepted application is available for cleanup.",
        );
      },
    });
    expect(await idle.dropRemoved()).toEqual({ kind: "not-eligible" });
  });

  it("reports a confirmed deletion of removed data that is still pending, coded KST_DATA_CHANGE_REFUSED", async () => {
    const f = fixture();
    const events: ProjectActivityEventV1[] = [];
    const owner = createProjectDatabaseCleanup({
      ...f.dependencies,
      removedData: "delete",
      emit: (event) => {
        events.push(event);
      },
    });
    const coded = {
      code: "KST_DATA_CHANGE_REFUSED",
      fault: "user",
      repair: {
        id: "review-database-cleanup",
        params: { component: "project-database-cleanup", reason: "not-eligible" },
      },
    };
    // Not drained and nothing confirmed: nothing to report.
    f.setDrained(false);
    expect(await owner.dropRemoved()).toEqual({ kind: "not-drained" });
    expect(events).toEqual([]);
    // Not drained with a confirmed deletion: the person sees it waiting.
    f.setPending([
      { entity: "Company", field: "" },
      { entity: "Task", field: "note" },
    ]);
    expect(await owner.dropRemoved()).toEqual({ kind: "not-drained" });
    expect(events).toMatchObject([
      {
        kind: "note",
        component: "database-cleanup",
        level: "warn",
        message:
          "deleting removed data waits for the previous version to stop: entity Company, field Task.note",
        detail: {
          waiting: "drain",
          pending: [
            { entity: "Company", field: "" },
            { entity: "Task", field: "note" },
          ],
          diagnostic: coded,
        },
      },
    ]);
    // Drained, but other tables still reference a confirmed entity: kept and reported.
    events.length = 0;
    f.setDrained(true);
    f.setKept([{ entity: "Company", referencedBy: ["invoice"] }]);
    expect(await owner.dropRemoved()).toMatchObject({
      kind: "dropped",
      dropped: { kept: [{ entity: "Company" }] },
    });
    expect(events[0]).toMatchObject({
      level: "warn",
      message:
        "deleting removed data waits for references to go: entity Company (referenced by invoice)",
      detail: {
        waiting: "references",
        kept: [{ entity: "Company", referencedBy: ["invoice"] }],
        diagnostic: coded,
      },
    });
  });

  it("does not report an interrupted request as still running after recovery", async () => {
    const f = fixture();
    const request = await f.owner.request("drop-note");
    await f.dependencies.store.replace({
      consented: true,
      waited: false,
      result: { ...request, outcome: "waiting" },
    });
    const reopened = createProjectDatabaseCleanup(f.dependencies);
    await reopened.recover();
    expect(reopened.status().operation).toMatchObject({ outcome: "unknown" });
    expect(await reopened.request("drop-note")).toMatchObject({ outcome: "unknown" });
    expect(f.drops()).toBe(0);
    expect(await reopened.confirm(request.operationId!)).toMatchObject({ outcome: "completed" });
    expect(await reopened.request("drop-note")).toMatchObject({ outcome: "completed" });
    expect(f.drops()).toBe(1);
  });
});
