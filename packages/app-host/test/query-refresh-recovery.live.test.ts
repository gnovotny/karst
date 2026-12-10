/** Canonical PostgreSQL recovery journeys and production HTTP lifecycle. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { rm } from "node:fs/promises";

import type { QueryRefreshEvent } from "@karst/client-runtime";

import type { HostInternalDiagnostic, ServerHost } from "../src/host.js";
import { ModuleExecutor } from "../src/module-executor.js";
import {
  authorizedRawTaskUpdate,
  authorizedSelect,
  commitProjectShapeFact,
  commitTaskWrite,
  commitNoteWrite,
  compactThrough,
  CURSOR_STREAM_ID,
  dropPersistentPostgresRecovery,
  journalAfter,
  NOTE_QUERY,
  openPersistentPostgresRecovery,
  recoveryIdentity,
  reopenPersistentPostgresRecovery,
  TASK_ID,
  NOTE_ENTITY,
  TASK_ENTITY,
  TASK_ID_TWO,
  TASK_QUERY,
  type RecoveryHarness,
} from "./query-refresh-recovery-support.js";
import {
  abortQueryGet,
  attachRefresh,
  getQuery,
  openCheckedLiveQuery,
  openProductionQueryHost,
  openRefreshTransport,
  queryFault,
  queryProducer,
  queryRecovery,
  queryWriter,
  QUERY_REFRESH_TEST_DISCONNECT_GRACE_MS,
  waitForFrame,
  waitUntil,
  type ProductionQueryHost,
} from "./query-refresh-production-support.js";
import { QUERY_WIRE_PINS } from "./query-wire-support.js";
import {
  insertProjectServiceRows,
  projectRowsBinding,
  updateProjectServiceRows,
} from "../src/project-rows.js";

const harnesses: RecoveryHarness[] = [];
const databases = new Set<string>();
const productionHosts: ProductionQueryHost[] = [];

afterEach(async () => {
  for (const opened of productionHosts.splice(0)) {
    await opened.host.close();
    await rm(opened.root, { recursive: true, force: true });
  }
  for (const harness of harnesses.splice(0)) await harness.close();
  for (const databaseName of databases) await dropPersistentPostgresRecovery(databaseName);
  databases.clear();
});

async function open(): Promise<RecoveryHarness> {
  const harness = await openPersistentPostgresRecovery();
  harnesses.push(harness);
  if (harness.databaseName !== undefined) databases.add(harness.databaseName);
  return harness;
}

describe("query refresh crash-window recovery on PostgreSQL", () => {
  it("proves overlapping commit-order serialization and scope-unknown global refresh", async () => {
    const harness = await open();
    const packet = await authorizedSelect(harness.binding);
    const first = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: recoveryIdentity({ sessionId: "t11-overlap-a", encodedArguments: '["a"]' }),
      packet,
    });
    const second = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: recoveryIdentity({ sessionId: "t11-overlap-b", encodedArguments: '["b"]' }),
      packet,
    });
    const firstFrames: QueryRefreshEvent[] = [];
    const secondFrames: QueryRefreshEvent[] = [];
    harness.assembly.recovery.subscribe(first.binding.handle, (event) => {
      firstFrames.push(event);
      return true;
    });
    harness.assembly.recovery.subscribe(second.binding.handle, (event) => {
      secondFrames.push(event);
      return true;
    });
    harness.assembly.recovery.fault.notificationsEnabled = false;

    let releaseFirst!: () => void;
    const holdFirst = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstWriteFinished!: () => void;
    const firstOverlaps = new Promise<void>((resolve) => {
      firstWriteFinished = resolve;
    });
    const earlierTransaction = harness.runner.transaction(async (transaction) => {
      await transaction.project.insert("Task", {
        id: TASK_ID_TWO,
        title: "overlap-first-started",
      });
      firstWriteFinished();
      await holdFirst;
    });
    await firstOverlaps;

    const laterTransaction = harness.runner.transaction(async (transaction) => {
      await transaction.project.executeAuthorized!(
        await authorizedRawTaskUpdate(harness.binding, "overlap-second-committed-first"),
      );
    });
    try {
      await Promise.race([
        laterTransaction,
        new Promise<never>((_, reject) => {
          const timer = setTimeout(
            () => reject(new Error("second pooled transaction was head-lock blocked")),
            5_000,
          );
          timer.unref();
        }),
      ]);
    } finally {
      releaseFirst();
    }
    await earlierTransaction;

    expect(await journalAfter(harness, first.binding.head)).toMatchObject({
      type: "incremental",
      groups: [
        { cursor: { position: "1" }, facts: [{ kind: "scope-unknown" }] },
        { cursor: { position: "2" }, facts: [{ kind: "row", table: "task" }] },
      ],
    });
    const scan = await harness.assembly.producer.scanBinding(first.binding.handle);
    expect(scan).toMatchObject({
      outcome: "refresh",
      record: { dirtyHead: { position: "2" }, scanned: { position: "2" } },
    });
    await harness.assembly.recovery.recoverAttached();
    expect(firstFrames).toEqual([{ type: "refresh", generation: 1 }]);
    expect(secondFrames).toEqual([{ type: "refresh", generation: 1 }]);
    expect(JSON.stringify([firstFrames, secondFrames])).not.toContain(
      "overlap-second-committed-first",
    );
    const replacement = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: first.binding.identity,
      packet,
    });
    expect(replacement.value).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: TASK_ID, title: "overlap-second-committed-first" }),
        expect.objectContaining({ id: TASK_ID_TWO, title: "overlap-first-started" }),
      ]),
    );

    const rollbackProbe = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: recoveryIdentity({ sessionId: "t11-rollback-silence" }),
      packet,
    });
    const rollbackFrames: QueryRefreshEvent[] = [];
    harness.assembly.recovery.subscribe(rollbackProbe.binding.handle, (event) => {
      rollbackFrames.push(event);
      return true;
    });
    const rollbackPacket = await authorizedRawTaskUpdate(
      harness.binding,
      "must-not-survive-rollback",
    );
    await expect(
      harness.runner.transaction(async (transaction) => {
        await transaction.project.executeAuthorized!(rollbackPacket);
        throw new Error("T11 rollback");
      }),
    ).rejects.toThrow("T11 rollback");
    await harness.assembly.recovery.recoverAttached();
    expect(rollbackFrames).toEqual([]);
    const afterRollback = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: rollbackProbe.binding.identity,
      packet,
    });
    expect(afterRollback.value).toEqual(replacement.value);
  }, 60_000);

  it("fences an attached old producer on a committed PostgreSQL shape fact", async () => {
    const harness = await open();
    const produced = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: recoveryIdentity({ sessionId: "t11-shape-fence" }),
      packet: await authorizedSelect(harness.binding),
    });
    const frames: QueryRefreshEvent[] = [];
    harness.assembly.recovery.subscribe(produced.binding.handle, (event) => {
      frames.push(event);
      return true;
    });
    harness.assembly.recovery.fault.notificationsEnabled = false;

    await commitProjectShapeFact(harness);
    await harness.assembly.recovery.recoverAttached();

    expect(frames).toEqual([{ type: "close", generation: 1 }]);
    expect(harness.assembly.producer.lookup(produced.binding.handle)).toBeUndefined();
  }, 60_000);

  it("injects a crash after commit and before wake, then recovers without another write", async () => {
    const harness = await open();
    const packet = await authorizedSelect(harness.binding);
    const produced = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: recoveryIdentity(),
      packet,
    });
    const frames: unknown[] = [];
    harness.assembly.recovery.subscribe(produced.binding.handle, (event) => {
      frames.push(event);
      return true;
    });
    harness.assembly.recovery.fault.crashBeforeWake = true;

    await commitTaskWrite(harness, "beta");
    expect(harness.assembly.producer.lookup(produced.binding.handle)?.dirtyHead).toBeUndefined();
    expect(frames).toEqual([]);
    const committed = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: recoveryIdentity({ sessionId: "crash-commit-check" }),
      packet,
    });
    expect(committed.value).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: TASK_ID_TWO, title: "beta" })]),
    );

    await harness.assembly.recovery.recoverAttached();
    expect(harness.assembly.producer.lookup(produced.binding.handle)?.dirtyHead).toEqual({
      streamId: CURSOR_STREAM_ID,
      position: "1",
    });
    expect(frames).toEqual([{ type: "refresh", generation: 1 }]);
    expect(JSON.stringify(frames)).not.toContain("beta");
    expect(JSON.stringify(frames)).not.toContain("cursor");

    const refreshed = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: produced.binding.identity,
      packet,
    });
    expect(refreshed.value).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: TASK_ID, title: "alpha" }),
        expect.objectContaining({ id: TASK_ID_TWO, title: "beta" }),
      ]),
    );
  }, 60_000);

  it("converges when notifications are disabled without another application write", async () => {
    const harness = await open();
    const packet = await authorizedSelect(harness.binding);
    const produced = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: recoveryIdentity({ sessionId: "notify-off" }),
      packet,
    });
    const frames: unknown[] = [];
    harness.assembly.recovery.subscribe(produced.binding.handle, (event) => {
      frames.push(event);
      return true;
    });
    harness.assembly.recovery.fault.notificationsEnabled = false;
    await commitTaskWrite(harness, "gamma");
    expect(frames).toEqual([]);
    expect(harness.assembly.producer.lookup(produced.binding.handle)?.dirtyHead).toBeUndefined();
    await harness.assembly.recovery.recoverAttached();
    expect(frames).toEqual([{ type: "refresh", generation: 1 }]);
    const refreshed = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: produced.binding.identity,
      packet,
    });
    expect(refreshed.value).toEqual(
      expect.arrayContaining([expect.objectContaining({ title: "gamma" })]),
    );
  }, 60_000);

  it("refreshes a binding by poll after a project-service insert, which has no wake", async () => {
    const harness = await open();
    const packet = await authorizedSelect(harness.binding);
    const produced = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: recoveryIdentity({ sessionId: "project-rows-insert" }),
      packet,
    });
    const frames: unknown[] = [];
    harness.assembly.recovery.subscribe(produced.binding.handle, (event) => {
      frames.push(event);
      return true;
    });
    harness.assembly.recovery.fault.notificationsEnabled = false;
    // The project service writes through its own binding and runner, outside the host: no wake.
    const [id] = await insertProjectServiceRows(
      harness.port,
      projectRowsBinding([TASK_ENTITY, NOTE_ENTITY], undefined),
      { collection: "Task", data: [{ title: "seeded" }] },
    );
    expect(frames).toEqual([]);
    await harness.assembly.recovery.recoverAttached();
    expect(frames).toEqual([{ type: "refresh", generation: 1 }]);
    const refreshed = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: produced.binding.identity,
      packet,
    });
    expect(refreshed.value).toEqual(
      expect.arrayContaining([expect.objectContaining({ id, title: "seeded" })]),
    );
  }, 60_000);

  it("refreshes a binding by poll after a project-service update a person confirmed, which has no wake", async () => {
    const harness = await open();
    const rows = projectRowsBinding([TASK_ENTITY, NOTE_ENTITY], undefined);
    const [id] = await insertProjectServiceRows(harness.port, rows, {
      collection: "Task",
      data: [{ title: "before" }],
    });
    const packet = await authorizedSelect(harness.binding);
    const produced = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: recoveryIdentity({ sessionId: "project-rows-update" }),
      packet,
    });
    const frames: unknown[] = [];
    harness.assembly.recovery.subscribe(produced.binding.handle, (event) => {
      frames.push(event);
      return true;
    });
    harness.assembly.recovery.fault.notificationsEnabled = false;
    await updateProjectServiceRows(
      harness.port,
      rows,
      "Task",
      [{ id: id!, after: { title: "after" } }],
      () => true,
    );
    expect(frames).toEqual([]);
    await harness.assembly.recovery.recoverAttached();
    expect(frames).toEqual([{ type: "refresh", generation: 1 }]);
    const refreshed = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: produced.binding.identity,
      packet,
    });
    expect(refreshed.value).toEqual(
      expect.arrayContaining([expect.objectContaining({ id, title: "after" })]),
    );
  }, 60_000);

  it("reconnects a new process pool to the same Postgres and converges", async () => {
    const first = await open();
    const packet = await authorizedSelect(first.binding);
    const produced = await first.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: recoveryIdentity({ sessionId: "restart" }),
      packet,
    });
    const handle = produced.binding.handle;
    first.assembly.recovery.fault.crashBeforeWake = true;
    await commitTaskWrite(first, "reopened");
    const databaseName = first.databaseName!;
    await first.close();
    harnesses.splice(harnesses.indexOf(first), 1);

    const reopened = await reopenPersistentPostgresRecovery(databaseName);
    harnesses.push(reopened);
    expect(reopened.assembly.producer.lookup(handle)).toBeUndefined();
    const restored = await reopened.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: recoveryIdentity({ sessionId: "restart-2" }),
      packet: await authorizedSelect(reopened.binding),
    });
    expect(restored.value).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: TASK_ID_TWO, title: "reopened" })]),
    );
  }, 60_000);

  it("reconnects a dropped stream and refreshes from the durable journal", async () => {
    const harness = await open();
    const identity = recoveryIdentity({
      sessionId: "session:query-wire",
      activationId: QUERY_WIRE_PINS.activationId,
    });
    const produced = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity,
      packet: await authorizedSelect(harness.binding),
    });
    const initial = await harness.assembly.producer.scanBinding(produced.binding.handle);
    expect(initial?.outcome).toBe("current");
    harness.assembly.recovery.fault.notificationsEnabled = false;
    await commitTaskWrite(harness, "reconnect");
    expect(harness.assembly.producer.lookup(produced.binding.handle)?.dirtyHead).toBeUndefined();
    const reattached = await harness.assembly.producer.scanBinding(produced.binding.handle);
    expect(reattached?.outcome).toBe("refresh");
    expect(JSON.stringify(reattached)).not.toContain("reconnect");
    expect(harness.assembly.producer.lookup(produced.binding.handle)?.dirtyHead).toEqual({
      streamId: CURSOR_STREAM_ID,
      position: "1",
    });
    const refreshed = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity,
      packet: await authorizedSelect(harness.binding),
    });
    expect(refreshed.value).toEqual(
      expect.arrayContaining([expect.objectContaining({ title: "reconnect" })]),
    );
  }, 60_000);

  it("treats duplicate scans as idempotent and never publishes a value-bearing frame", async () => {
    const harness = await open();
    const produced = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: recoveryIdentity({ sessionId: "dup" }),
      packet: await authorizedSelect(harness.binding),
    });
    const frames: unknown[] = [];
    harness.assembly.recovery.subscribe(produced.binding.handle, (event) => {
      frames.push(event);
      return true;
    });
    await commitTaskWrite(harness, "dup");
    await harness.assembly.recovery.recoverAttached();
    await harness.assembly.recovery.recoverAttached();
    expect(harness.assembly.producer.lookup(produced.binding.handle)?.dirtyHead).toEqual({
      streamId: CURSOR_STREAM_ID,
      position: "1",
    });
    expect(
      frames.every(
        (frame) => frame !== undefined && (frame as { type: string }).type === "refresh",
      ),
    ).toBe(true);
    expect(JSON.stringify(frames)).not.toContain("dup");
    expect(JSON.stringify(frames)).not.toContain("value");
  }, 60_000);

  it("forces a below-floor resnapshot after complete-group compaction", async () => {
    const harness = await open();
    const packet = await authorizedSelect(harness.binding);
    const produced = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: recoveryIdentity({ sessionId: "compact" }),
      packet,
    });
    const frames: unknown[] = [];
    harness.assembly.recovery.subscribe(produced.binding.handle, (event) => {
      frames.push(event);
      return true;
    });
    harness.assembly.recovery.fault.notificationsEnabled = false;
    await commitTaskWrite(harness, "compacted");
    await compactThrough(harness, "1");
    expect(await journalAfter(harness, produced.binding.head)).toMatchObject({
      type: "full-snapshot",
      reason: "below-floor",
      floor: { streamId: CURSOR_STREAM_ID, position: "1" },
    });
    // A full snapshot never advances the scan position and always refreshes.
    const scan = await harness.assembly.producer.scanBinding(produced.binding.handle);
    expect(scan).toMatchObject({
      outcome: "refresh",
      record: { scanned: produced.binding.head, dirtyHead: { position: "1" } },
    });
    await harness.assembly.recovery.recoverAttached();
    expect(frames.length).toBeGreaterThanOrEqual(1);
    expect(frames.every((frame) => (frame as { type: string }).type === "refresh")).toBe(true);
    const refreshed = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: produced.binding.identity,
      packet,
    });
    expect(refreshed.head).toEqual({ streamId: CURSOR_STREAM_ID, position: "1" });
    expect(refreshed.value).toEqual(
      expect.arrayContaining([expect.objectContaining({ title: "compacted" })]),
    );
  }, 60_000);

  it("keeps one producer dirty while another advances and retries without another write", async () => {
    const harness = await open();
    const packet = await authorizedSelect(harness.binding);
    const first = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: recoveryIdentity({ sessionId: "producer-a", generation: 1 }),
      packet,
    });
    const second = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: recoveryIdentity({ sessionId: "producer-b", generation: 1 }),
      packet,
    });
    const framesA: unknown[] = [];
    const framesB: unknown[] = [];
    harness.assembly.recovery.subscribe(first.binding.handle, (event) => {
      framesA.push(event);
      return true;
    });
    harness.assembly.recovery.subscribe(second.binding.handle, (event) => {
      framesB.push(event);
      return true;
    });
    harness.assembly.recovery.fault.notificationsEnabled = false;
    await commitTaskWrite(harness, "shared");
    await harness.assembly.recovery.recoverAttached();
    expect(framesA).toEqual([{ type: "refresh", generation: 1 }]);
    expect(framesB).toEqual([{ type: "refresh", generation: 1 }]);

    const advanced = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: second.binding.identity,
      packet,
    });
    expect(advanced.value).toEqual(
      expect.arrayContaining([expect.objectContaining({ title: "shared" })]),
    );
    harness.assembly.recovery.fault.failNextScan(first.binding.handle);
    await harness.assembly.recovery.recoverAttached();
    expect(harness.assembly.producer.lookup(first.binding.handle)?.dirtyHead).toEqual({
      streamId: CURSOR_STREAM_ID,
      position: "1",
    });
    await harness.assembly.recovery.recoverAttached();
    expect(framesA.length).toBeGreaterThanOrEqual(2);
    const retried = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: first.binding.identity,
      packet,
    });
    expect(retried.value).toEqual(advanced.value);
  }, 60_000);

  it("refreshes only on related commits and keeps a relevant group between unrelated ones", async () => {
    const harness = await open();
    const packet = await authorizedSelect(harness.binding);
    const tasks = await harness.assembly.producer.produce({
      identity: recoveryIdentity({ sessionId: "filter-tasks" }),
      callableId: TASK_QUERY,
      packet,
    });
    const notes = await harness.assembly.producer.produce({
      identity: recoveryIdentity({ sessionId: "filter-notes" }),
      callableId: NOTE_QUERY,
      packet: await authorizedSelect(harness.binding, "note"),
    });
    expect(tasks.metadata).toEqual({ handle: tasks.binding.handle });
    expect(harness.assembly.producer.lookup(tasks.binding.handle)?.dependency).toEqual({
      kind: "tables",
      tables: new Set(["task"]),
    });
    const taskFrames: unknown[] = [];
    const noteFrames: unknown[] = [];
    harness.assembly.recovery.subscribe(tasks.binding.handle, (event) => {
      taskFrames.push(event);
      return true;
    });
    harness.assembly.recovery.subscribe(notes.binding.handle, (event) => {
      noteFrames.push(event);
      return true;
    });

    // Wake: an unrelated commit leaves the task binding current and advances its scan.
    await commitNoteWrite(harness, "first");
    await harness.assembly.recovery.recoverAttached();
    expect(taskFrames).toEqual([]);
    // The notification pass and the explicit pass each republish a dirty binding's refresh.
    expect(noteFrames.length).toBeGreaterThan(0);
    expect(noteFrames).toEqual(noteFrames.map(() => ({ type: "refresh", generation: 1 })));
    expect(harness.assembly.producer.lookup(tasks.binding.handle)).toMatchObject({
      scanned: { position: "1" },
    });
    expect(harness.assembly.producer.lookup(tasks.binding.handle)?.dirtyHead).toBeUndefined();

    harness.assembly.recovery.fault.notificationsEnabled = false;
    await commitNoteWrite(harness, "second");
    await commitNoteWrite(harness, "third");
    await harness.assembly.recovery.recoverAttached();
    expect(taskFrames).toEqual([]);
    expect(harness.assembly.producer.lookup(tasks.binding.handle)?.scanned.position).toBe("3");

    // Unrelated, related, unrelated in one scan: the related group stays dirty.
    await commitNoteWrite(harness, "fourth");
    await commitTaskWrite(harness, "related");
    await commitNoteWrite(harness, "sixth");
    await harness.assembly.recovery.recoverAttached();
    expect(taskFrames).toEqual([{ type: "refresh", generation: 1 }]);
    expect(harness.assembly.producer.lookup(tasks.binding.handle)).toMatchObject({
      dirtyHead: { position: "5" },
      scanned: { position: "6" },
    });
  }, 60_000);

  it("stays silent after disposal and does not retain an unowned binding", async () => {
    const harness = await open();
    const produced = await harness.assembly.producer.produce({
      callableId: TASK_QUERY,
      identity: recoveryIdentity({ sessionId: "dispose" }),
      packet: await authorizedSelect(harness.binding),
    });
    const frames: unknown[] = [];
    const publish = (event: { type: string }): boolean => {
      frames.push(event);
      return true;
    };
    harness.assembly.recovery.subscribe(produced.binding.handle, publish);
    harness.assembly.producer.dispose(produced.binding.handle);
    await commitTaskWrite(harness, "disposed");
    await harness.assembly.recovery.recoverAttached();
    expect(frames).toEqual([]);
    expect(harness.assembly.producer.lookup(produced.binding.handle)).toBeUndefined();
  }, 60_000);
});

describe("query refresh production HTTP lifecycle on PostgreSQL", () => {
  /**
   * Long enough that two GETs and two attaches finish inside it on a loaded host;
   * short enough that waiting out one expiry stays cheap.
   */
  const INDEPENDENCE_GRACE_MS = 2_000;

  async function openHost(
    graceMs?: number,
    retryDelayMs?: number,
  ): Promise<{
    readonly harness: RecoveryHarness;
    readonly opened: ProductionQueryHost;
    readonly diagnostics: HostInternalDiagnostic[];
  }> {
    const harness = await open();
    const diagnostics: HostInternalDiagnostic[] = [];
    const opened = await openProductionQueryHost({
      version: "query-refresh-production-pg",
      tenantId: "query-refresh-production-pg",
      port: harness.port,
      ...(graceMs === undefined ? {} : { queryRefreshDisconnectGraceMs: graceMs }),
      ...(retryDelayMs === undefined ? {} : { queryRefreshRetryDelayMs: retryDelayMs }),
      diagnosticSink: (diagnostic) => {
        diagnostics.push(diagnostic);
      },
    });
    productionHosts.push(opened);
    return { harness, opened, diagnostics };
  }

  /** POST the exact wire DTO for one B; returns the status and the operator reports it caused. */
  async function postBinding(
    opened: ProductionQueryHost,
    diagnostics: readonly HostInternalDiagnostic[],
    body: Readonly<Record<string, unknown>>,
  ): Promise<{ readonly status: number; readonly reports: readonly HostInternalDiagnostic[] }> {
    const before = diagnostics.length;
    const response = await fetch(`${opened.origin}/_server/query-refresh`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    await response.arrayBuffer();
    return { status: response.status, reports: diagnostics.slice(before) };
  }

  /** The refusal an expired B earns: binding lookup, not the request-shape gate. */
  const EXPIRED_BINDING_REPORT = {
    code: "query-binding-refused",
    message: "query wire refused",
    reason: "query-binding-refused",
    phase: "binding-lookup",
    discriminator: "binding-inactive",
  } as const;

  /** A retirement flag on the exact DTO: the closed request gate refuses it before lookup. */
  const FINAL_FLAG_REPORT = {
    code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
    message: "query wire refused",
    reason: "query-ingress-refused",
    phase: "host-ingress",
    discriminator: "dto-shape",
  } as const;

  it("keeps two identical query bindings independently attachable and dirty", async () => {
    // Both GETs complete before either stream attaches. The grace must outlast a loaded
    // second GET so this independence check cannot turn into an expiry test.
    const { opened } = await openHost(INDEPENDENCE_GRACE_MS);
    const first = await getQuery(opened, ["alpha"]);
    const second = await getQuery(opened, ["alpha"]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.handle).not.toBe(second.handle);
    const producer = queryProducer(opened)!;
    expect(producer.lookup(first.handle!)).toBeDefined();
    expect(producer.lookup(second.handle!)).toBeDefined();

    const transport = openRefreshTransport(opened);
    const firstFrames: QueryRefreshEvent[] = [];
    const secondFrames: QueryRefreshEvent[] = [];
    const firstStream = transport.open(
      { binding: first.handle! },
      {
        publish: (event) => {
          firstFrames.push(event);
        },
      },
    );
    const secondStream = transport.open(
      { binding: second.handle! },
      {
        publish: (event) => {
          secondFrames.push(event);
        },
      },
    );
    try {
      await waitForFrame(firstFrames, (event) => event.type === "ready");
      await waitForFrame(secondFrames, (event) => event.type === "ready");
      expect(producer.lookup(first.handle!)).toBeDefined();
      expect(producer.lookup(second.handle!)).toBeDefined();
      await queryWriter(opened)!.transaction(async (transaction) => {
        await transaction.project.insert("task", {
          id: TASK_ID_TWO,
          title: "alpha",
        });
      });
      await waitForFrame(firstFrames, (event) => event.type === "refresh");
      await waitForFrame(secondFrames, (event) => event.type === "refresh");
      const secondDirty = producer.lookup(second.handle!)?.dirtyHead;
      expect(secondDirty).toBeDefined();
      firstStream.dispose();
      await waitUntil(
        () => producer.lookup(first.handle!) === undefined,
        4 * INDEPENDENCE_GRACE_MS,
      );
      expect(producer.lookup(second.handle!)?.dirtyHead).toEqual(secondDirty);
      expect(producer.lookup(second.handle!)?.handle).toBe(second.handle);
    } finally {
      firstStream.dispose();
      secondStream.dispose();
    }
  }, 60_000);

  it.each([
    [
      "refreshLiveQueries",
      async (host: ServerHost, readInFlight: () => Promise<void>) => {
        await readInFlight();
        host.refreshLiveQueries();
      },
    ],
    [
      // The read starts on the new generation, after the apply replaced the old one and before
      // the host marks: one running on the old generation would hold its disposal, and the apply.
      "applyEnvironment, once its generations are replaced,",
      async (host: ServerHost, readInFlight: () => Promise<void>) => {
        const apply = ModuleExecutor.prototype.applyEnvironment;
        const replaced = vi
          .spyOn(ModuleExecutor.prototype, "applyEnvironment")
          .mockImplementation(async function (this: ModuleExecutor, input) {
            const answer = await apply.call(this, input);
            await readInFlight();
            return answer;
          });
        try {
          await expect(host.applyEnvironment({ changes: [], names: [] })).resolves.toEqual({
            outcome: "generation",
            serverSide: expect.any(String),
          });
        } finally {
          replaced.mockRestore();
        }
      },
    ],
  ] as const)(
    "%s reaches an attached binding, an unattached one and one whose read is still running, with no write",
    async (_name, mark) => {
      // No binding may expire while the read below waits on its lock.
      const { harness, opened } = await openHost(30_000);
      const producer = queryProducer(opened)!;
      const first = await getQuery(opened, ["alpha"]);
      const unattached = await getQuery(opened, ["alpha"]);
      const streams: { readonly dispose: () => void }[] = [];
      const attach = async (handle: string | null) => {
        const attached = await attachRefresh(opened, handle!);
        streams.push(attached.stream);
        return attached.frames;
      };
      try {
        const firstFrames = await attach(first.handle);
        expect(firstFrames.map((event) => event.type)).toEqual(["ready"]);

        // A read in flight: its select waits on this lock, after the read took its generation.
        let release!: () => void;
        let acquired!: () => void;
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        const locked = new Promise<void>((resolve) => {
          acquired = resolve;
        });
        const blocker = harness.port.transaction(async (session) => {
          await session.execute({
            sql: "lock table public.task in access exclusive mode",
            params: [],
            result: "rows",
          });
          acquired();
          await held;
        });
        let running: ReturnType<typeof getQuery> | undefined;
        try {
          await locked;
          await mark(opened.host, async () => {
            let issued = producer.nextGeneration();
            running = getQuery(opened, ["alpha"]);
            // Each probe takes one generation, so a step of two is the read's.
            await waitUntil(() => {
              const next = producer.nextGeneration();
              const began = next - issued > 1;
              issued = next;
              return began;
            });
            expect(producer.lookup(first.handle!)?.dirtyHead).toBeUndefined();
          });
        } finally {
          release();
          await blocker;
        }
        await waitForFrame(firstFrames, (event) => event.type === "refresh");
        expect((await attach(unattached.handle)).map((event) => event.type)).toEqual(["refresh"]);
        const ran = await running!;
        expect(ran.status).toBe(200);
        expect((await attach(ran.handle)).map((event) => event.type)).toEqual(["refresh"]);

        // A read that began after the call saw the new values: its binding is current.
        const later = await getQuery(opened, ["alpha"]);
        expect((await attach(later.handle)).map((event) => event.type)).toEqual(["ready"]);
      } finally {
        for (const stream of streams) stream.dispose();
      }
    },
    60_000,
  );

  it("runs GET, rejects unauthorized close, and keeps independent attached bindings through a write", async () => {
    const { opened, diagnostics } = await openHost(QUERY_REFRESH_TEST_DISCONNECT_GRACE_MS);
    const initial = await getQuery(opened, ["alpha"]);
    expect(initial.status).toBe(200);
    expect(initial.handle).toMatch(/^[A-Za-z0-9_-]+$/);
    const producer = queryProducer(opened)!;
    const predecessor = initial.handle!;
    expect(producer.lookup(predecessor)?.identity.generation).toBe(1);
    const frames: QueryRefreshEvent[] = [];
    const transport = openRefreshTransport(opened);
    const stream = transport.open(
      { binding: predecessor },
      {
        publish: (event) => {
          frames.push(event);
        },
      },
    );
    await waitForFrame(frames, (event) => event.type === "ready" || event.type === "refresh");
    expect(JSON.stringify(frames)).not.toContain("alpha");
    expect(JSON.stringify(frames)).not.toContain("cursor");

    // The exact DTO plus a retirement flag: refused at the request gate for `final`.
    const attacked = await postBinding(opened, diagnostics, {
      bindings: [predecessor],
      final: true,
    });
    expect(attacked.status).toBe(403);
    expect(attacked.reports).toEqual([FINAL_FLAG_REPORT]);
    expect(producer.lookup(predecessor)?.handle).toBe(predecessor);
    expect(frames.some((event) => event.type === "close" || event.type === "failure")).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, QUERY_REFRESH_TEST_DISCONNECT_GRACE_MS * 3));
    expect(producer.lookup(predecessor)?.handle).toBe(predecessor);

    await queryWriter(opened)!.transaction(async (transaction) => {
      await transaction.project.insert("task", {
        id: TASK_ID_TWO,
        title: "alpha",
      });
    });
    await waitForFrame(frames, (event) => event.type === "refresh");
    expect(frames.every((event) => event.generation === 1)).toBe(true);

    const replacement = await getQuery(opened, ["alpha"]);
    expect(replacement.status).toBe(200);
    expect(replacement.handle).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(replacement.handle).not.toBe(predecessor);
    expect(replacement.body).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: TASK_ID_TWO, title: "alpha" })]),
    );
    const successor = replacement.handle!;
    expect(producer.lookup(predecessor)?.handle).toBe(predecessor);
    const successorFrames: QueryRefreshEvent[] = [];
    const successorStream = transport.open(
      { binding: successor },
      {
        publish: (event) => {
          successorFrames.push(event);
        },
      },
    );
    await waitForFrame(
      successorFrames,
      (event) => event.type === "ready" || event.type === "refresh",
    );
    expect(producer.lookup(predecessor)?.handle).toBe(predecessor);
    await new Promise((resolve) => setTimeout(resolve, QUERY_REFRESH_TEST_DISCONNECT_GRACE_MS * 3));
    expect(producer.lookup(successor)?.handle).toBe(successor);
    stream.dispose();
    await waitUntil(() => producer.lookup(predecessor) === undefined);
    expect(producer.lookup(successor)?.handle).toBe(successor);
    successorStream.dispose();
  }, 60_000);

  it("binds each GET to the tables its query read and refreshes only related bindings", async () => {
    const { opened } = await openHost();
    const producer = queryProducer(opened)!;
    const recovery = queryRecovery(opened)!;
    const ids = opened.queryReferenceIds;
    const gets = {
      tasks: await getQuery(opened, ["alpha"], ids.listTasks),
      notes: await getQuery(opened, ["alpha"], ids.listNotes),
      joined: await getQuery(opened, ["alpha"], ids.listTaskNotes),
      wide: await getQuery(opened, ["alpha"], ids.listWide),
    };
    for (const get of Object.values(gets)) expect(get.status).toBe(200);
    const dependency = (name: keyof typeof gets) => producer.lookup(gets[name].handle!)?.dependency;
    expect(dependency("tasks")).toEqual({ kind: "tables", tables: new Set(["task"]) });
    expect(dependency("notes")).toEqual({ kind: "tables", tables: new Set(["note"]) });
    expect(dependency("joined")).toEqual({ kind: "tables", tables: new Set(["task", "note"]) });
    // Its envelope reads `db.*` through the aliased root; its run read only `task`.
    expect(dependency("wide")).toEqual({ kind: "tables", tables: new Set(["task"]) });
    // The browser receives only the opaque handle.
    expect(JSON.stringify(Object.values(gets).map((get) => get.body))).not.toContain("tables");

    const attached = {
      tasks: await attachRefresh(opened, gets.tasks.handle!),
      notes: await attachRefresh(opened, gets.notes.handle!),
      joined: await attachRefresh(opened, gets.joined.handle!),
      wide: await attachRefresh(opened, gets.wide.handle!),
    };
    const refreshes = (name: keyof typeof attached) =>
      attached[name].frames.filter((event) => event.type === "refresh").length;
    try {
      for (const stream of Object.values(attached)) {
        expect(stream.frames).toEqual([{ type: "ready", generation: expect.any(Number) }]);
      }
      const writeNote = () =>
        queryWriter(opened)!.transaction(async (transaction) => {
          await transaction.project.insert("note", {
            id: globalThis.crypto.randomUUID(),
            title: "alpha",
          });
        });

      // Wake: a note commit refreshes note readers only.
      await writeNote();
      for (const name of ["notes", "joined"] as const) {
        await waitForFrame(attached[name].frames, (event) => event.type === "refresh");
      }
      await recovery.recoverAttached();
      expect(refreshes("tasks")).toBe(0);
      expect(refreshes("wide")).toBe(0);

      // Disconnect, unrelated commit, reconnect: the exact B attaches ready.
      recovery.fault.notificationsEnabled = false;
      attached.tasks.stream.dispose();
      await writeNote();
      const reconnected = await attachRefresh(opened, gets.tasks.handle!);
      attached.tasks = reconnected;
      expect(reconnected.frames).toEqual([{ type: "ready", generation: expect.any(Number) }]);

      // Poll only: a related commit still reaches the task reader.
      await queryWriter(opened)!.transaction(async (transaction) => {
        await transaction.project.insert("task", { id: TASK_ID_TWO, title: "alpha" });
      });
      await waitForFrame(reconnected.frames, (event) => event.type === "refresh");
    } finally {
      for (const stream of Object.values(attached)) stream.stream.dispose();
    }
  }, 60_000);

  it("reconnects the exact B after stream abort within the disconnect grace", async () => {
    const { opened } = await openHost();
    const initial = await getQuery(opened, ["alpha"]);
    const handle = initial.handle!;
    const producer = queryProducer(opened)!;
    const transport = openRefreshTransport(opened);
    const firstFrames: QueryRefreshEvent[] = [];
    const first = transport.open(
      { binding: handle },
      {
        publish: (event) => {
          firstFrames.push(event);
        },
      },
    );
    await waitForFrame(firstFrames, (event) => event.type === "ready");
    first.dispose();
    expect(producer.lookup(handle)?.handle).toBe(handle);
    const reconnectFrames: QueryRefreshEvent[] = [];
    const reconnect = transport.open(
      { binding: handle },
      {
        publish: (event) => {
          reconnectFrames.push(event);
        },
      },
    );
    await waitForFrame(
      reconnectFrames,
      (event) => event.type === "ready" || event.type === "refresh",
    );
    expect(producer.lookup(handle)?.handle).toBe(handle);
    reconnect.dispose();
  }, 60_000);

  it("does not publish a stale generation when expiry races an in-flight scan", async () => {
    const { opened, diagnostics } = await openHost(QUERY_REFRESH_TEST_DISCONNECT_GRACE_MS);
    const initial = await getQuery(opened, ["alpha"]);
    const handle = initial.handle!;
    const producer = queryProducer(opened)!;
    const recovery = queryRecovery(opened)!;
    const frames: QueryRefreshEvent[] = [];
    const stream = openRefreshTransport(opened).open(
      { binding: handle },
      {
        publish: (event) => {
          frames.push(event);
        },
      },
    );
    await waitForFrame(frames, (event) => event.type === "ready");
    const releaseScan = recovery.fault.holdNextScan(handle);
    await queryWriter(opened)!.transaction(async (transaction) => {
      await transaction.project.insert("task", {
        id: TASK_ID_TWO,
        title: "alpha",
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    stream.dispose();
    await waitUntil(() => producer.lookup(handle) === undefined);
    const generationAtExpiry = frames.map((event) => event.generation);
    releaseScan();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(producer.lookup(handle)).toBeUndefined();
    expect(frames.map((event) => event.generation)).toEqual(generationAtExpiry);
    const refused = await postBinding(opened, diagnostics, { bindings: [handle] });
    expect(refused.status).toBe(403);
    expect(refused.reports).toEqual([EXPIRED_BINDING_REPORT]);
  }, 60_000);

  it("expires an initial GET with no POST attachment", async () => {
    const { opened, diagnostics } = await openHost(QUERY_REFRESH_TEST_DISCONNECT_GRACE_MS);
    const initial = await getQuery(opened, ["alpha"]);
    const handle = initial.handle!;
    const producer = queryProducer(opened)!;
    expect(producer.lookup(handle)?.handle).toBe(handle);
    await waitUntil(() => producer.lookup(handle) === undefined);
    const refused = await postBinding(opened, diagnostics, { bindings: [handle] });
    expect(refused.status).toBe(403);
    expect(refused.reports).toEqual([EXPIRED_BINDING_REPORT]);
    await queryRecovery(opened)!.recoverAttached();
    expect(producer.lookup(handle)).toBeUndefined();
  }, 60_000);

  it("expires B when the GET body is aborted before attachment", async () => {
    const { opened, diagnostics } = await openHost(QUERY_REFRESH_TEST_DISCONNECT_GRACE_MS);
    const aborted = await abortQueryGet(opened, ["alpha"]);
    const handle = aborted.handle!;
    expect(handle).toMatch(/^[A-Za-z0-9_-]+$/);
    const producer = queryProducer(opened)!;
    expect(producer.lookup(handle)?.handle).toBe(handle);
    await waitUntil(() => producer.lookup(handle) === undefined);
    const refused = await postBinding(opened, diagnostics, { bindings: [handle] });
    expect(refused.status).toBe(403);
    expect(refused.reports).toEqual([EXPIRED_BINDING_REPORT]);
  }, 60_000);

  it("recovers a host crash between commit and wake, then expires an unattached binding without losing the dirty state", async () => {
    const { opened } = await openHost(QUERY_REFRESH_TEST_DISCONNECT_GRACE_MS);
    const initial = await getQuery(opened, ["alpha"]);
    const predecessor = initial.handle!;
    const producer = queryProducer(opened)!;
    const recovery = queryRecovery(opened)!;
    const attached = await attachRefresh(opened, predecessor);
    const framesBeforeWrite = attached.frames.length;
    // The host's own recovery: the committed write's wake throws once, and no poll may
    // paper over it before the explicit recovery below.
    recovery.fault.pollingEnabled = false;
    recovery.fault.crashBeforeWake = true;
    await queryWriter(opened)!.transaction(async (transaction) => {
      await transaction.project.insert("task", {
        id: TASK_ID_TWO,
        title: "alpha",
      });
    });
    expect(producer.lookup(predecessor)?.dirtyHead).toBeUndefined();
    expect(attached.frames.slice(framesBeforeWrite)).toEqual([]);
    await recovery.recoverAttached();
    recovery.fault.pollingEnabled = true;
    await waitUntil(() => attached.frames.length > framesBeforeWrite);
    expect(attached.frames.slice(framesBeforeWrite)).toEqual([{ type: "refresh", generation: 1 }]);
    expect(JSON.stringify(attached.frames)).not.toContain(TASK_ID_TWO);
    const dirty = producer.lookup(predecessor)?.dirtyHead;
    expect(dirty).toEqual({
      streamId: CURSOR_STREAM_ID,
      position: "1",
    });
    const successorGet = await getQuery(opened, ["alpha"]);
    const successor = successorGet.handle!;
    expect(successor).not.toBe(predecessor);
    expect(producer.lookup(predecessor)?.handle).toBe(predecessor);
    await waitUntil(() => producer.lookup(successor) === undefined);
    expect(producer.lookup(predecessor)?.handle).toBe(predecessor);
    expect(producer.lookup(predecessor)?.dirtyHead).toEqual(dirty);
    const liveQuery = openCheckedLiveQuery(opened);
    const retried = await liveQuery.get("alpha");
    expect(retried.ok).toBe(true);
    expect(retried.handle).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(retried.handle).not.toBe(predecessor);
    expect(producer.lookup(predecessor)?.handle).toBe(predecessor);
    expect(producer.lookup(retried.handle!)?.handle).toBe(retried.handle);
    expect(retried.body).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: TASK_ID_TWO, title: "alpha" })]),
    );
    liveQuery.dispose();
    attached.stream.dispose();
    await waitUntil(() => producer.lookup(predecessor) === undefined);
  }, 60_000);

  it("retries a failed checked GET from the live coordinator without another write", async () => {
    const RETRY_DELAY_MS = 50;
    const { opened } = await openHost(QUERY_REFRESH_TEST_DISCONNECT_GRACE_MS, RETRY_DELAY_MS);
    const liveQuery = openCheckedLiveQuery(opened);
    const producer = queryProducer(opened)!;
    const admitted = await liveQuery.get("alpha");
    expect(admitted.ok).toBe(true);
    expect(admitted.handle).toMatch(/^[A-Za-z0-9_-]+$/);
    const predecessor = admitted.handle!;
    await waitUntil(() => producer.lookup(predecessor)?.handle === predecessor);
    const encoded = producer.lookup(predecessor)!.identity.query.encodedArguments;
    queryFault(opened)!.failNextAuthorizedSelect(encoded);
    await queryWriter(opened)!.transaction(async (transaction) => {
      await transaction.project.insert("task", {
        id: TASK_ID_TWO,
        title: "alpha",
      });
    });
    await waitUntil(() => liveQuery.results.some((result) => result.ok === false));
    expect(producer.lookup(predecessor)?.dirtyHead).toEqual({
      streamId: CURSOR_STREAM_ID,
      position: "1",
    });
    // The failed GET left the binding dirty at the announced position; it is repeated after the delay.
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    await queryRecovery(opened)!.recoverAttached();
    await waitUntil(() =>
      liveQuery.results.some(
        (result) => result.ok && result.handle !== null && result.handle !== predecessor,
      ),
    );
    // Under load a replacement GET can outlive the disconnect grace before its attach, so the
    // coordinator requests another binding. An unattached binding expires; exactly the
    // attached successor stays retained.
    const retainedSuccessors = () =>
      liveQuery.results.filter(
        (result) =>
          result.ok &&
          result.handle !== null &&
          result.handle !== predecessor &&
          producer.lookup(result.handle)?.handle === result.handle,
      );
    await waitUntil(() => producer.lookup(predecessor) === undefined);
    await waitUntil(() => retainedSuccessors().length === 1);
    await new Promise((resolve) => setTimeout(resolve, 2 * QUERY_REFRESH_TEST_DISCONNECT_GRACE_MS));
    expect(retainedSuccessors()).toHaveLength(1);
    expect(JSON.stringify(liveQuery.results)).not.toContain('"final"');
    liveQuery.dispose();
  }, 60_000);
});
