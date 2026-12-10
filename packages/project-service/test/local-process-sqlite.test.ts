// Local-process lifecycle: a SQLite project's file, with no database process.
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Transform, type Writable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import type { ProjectSnapshotV3 } from "@karst/authoring/project-session";
import { readProjectServiceAcceptedActivation } from "@karst/app-host/project-database";
import {
  MemoryProjectLifecycleStore,
  PRODUCTION_HOST_PROCESS_TENANT_ID,
  type LocalProcessResourceManifestV2,
} from "../src/local-process-lifecycle.js";
import { SqliteInfrastructure } from "../src/sqlite-infrastructure.js";
import type { BoundProjectPublication } from "../src/publication-store.js";
import { observeChildWorkCounters } from "./host-work-counters.js";
import { inspectStoppedProject } from "../src/inspect-stopped.js";
import { createRuntimeDatabaseCleanup } from "../src/project-database-cleanup-runtime.js";
import {
  useLocalProcessSuite,
  close,
  endpointOf,
  first,
  generationPorts,
  heldTransactionFirst,
  heldTransactionNoteRemoved,
  heldTransactionSecond,
  interpretedCalled,
  interpretedFirst,
  listen,
  nativeArtifactOf,
  ports,
  postNative,
  projectFixture,
  storedPublicationAt,
  realHostProcess,
  second,
  selectorFor,
  sqliteLifecycle,
  SQLITE_TEST_INSTANCE,
  TEST_INSTALLED_EPOCH,
} from "./local-process-fixture.js";

useLocalProcessSuite([
  "first",
  "second",
  "heldTransactionFirst",
  "heldTransactionSecond",
  "heldTransactionNoteRemoved",
  "interpretedCalled",
  "interpretedFirst",
]);

const routeOf = (name: string) => {
  const route = nativeArtifactOf(heldTransactionFirst).routes.find(
    (candidate) => candidate.handler.kind === "module" && candidate.handler.export === name,
  );
  if (route === undefined) throw new Error(`no route for ${name}`);
  return route.path;
};

/** A native first server's preview: it has no interpreted record, so the host holds it. */
const NATIVE_HELD = { kind: "held", reason: "executor" };
/**
 * An interpreted first server's preview on this fixture: after the attach, the host holds it for
 * the app's ES module, which boots only at a save.
 */
const ESM_HELD = { kind: "held", reason: "esm-module" };

describe("a SQLite project's local-process lifecycle", () => {
  it("makes a successor process wait for a host holding a transaction across a fetch, then serves", async () => {
    const { project, lease } = await projectFixture("sqlite");
    const state = new MemoryProjectLifecycleStore();
    let epoch = TEST_INSTALLED_EPOCH;
    const service = sqliteLifecycle(project, lease, state, await generationPorts(2), {
      installationEpochIdentity: () => epoch,
    });
    const active = await service.reconcileAccepted(
      heldTransactionFirst,
      selectorFor(heldTransactionFirst),
    );
    expect(active.ok, JSON.stringify(active)).toBe(true);
    if (!active.ok) return;
    const manifest = active.active.manifest as LocalProcessResourceManifestV2;
    expect(manifest.resources.database).toMatchObject({ kind: "borrowed-sqlite" });
    expect(manifest.sqlite).toMatchObject({ path: ".karst/runtime/sqlite" });
    expect(existsSync(join(project.karstDirectory, "runtime/sqlite"))).toBe(true);

    let reached!: () => void;
    const fetchReached = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const remote = createServer((_request, response) => {
      reached();
      void answered.then(() => response.end("ok"));
    });
    const [remotePort] = await ports(1);
    await listen(remote, remotePort!);
    try {
      const holding = postNative(await endpointOf(active), manifest, routeOf("holdAcrossFetch"), {
        url: `http://127.0.0.1:${remotePort}/`,
        title: "held",
      });
      // A refused call would never reach the fetch.
      await Promise.race([
        fetchReached,
        holding.then((refused) => {
          throw new Error(JSON.stringify(refused));
        }),
      ]);

      // The parent reads beside the live host while it holds the write lock.
      const infrastructure = new SqliteInfrastructure(project, SQLITE_TEST_INSTANCE);
      await expect(
        infrastructure.withDatabasePort(
          async (port) =>
            (
              await port.readStatement({
                result: "rows",
                sql: `select count(*) as rows from holds`,
                params: [],
              })
            ).rows,
        ),
      ).resolves.toEqual([{ rows: 0 }]);

      epoch = `b3:${"f".repeat(32)}`;
      let settled = false;
      const succeeding = service
        .reconcileAccepted(heldTransactionSecond, selectorFor(heldTransactionSecond))
        .finally(() => {
          settled = true;
        });
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(settled, "the successor did not wait for the held transaction").toBe(false);
      // Status answers while the successor waits.
      const inspectedWhileWaiting = await Promise.race([
        service.inspectSnapshot(),
        new Promise((resolve) => setTimeout(() => resolve("waiting"), 1_000)),
      ]);
      expect(inspectedWhileWaiting).not.toBe("waiting");

      answer();
      const held = await holding;
      expect(held.status, JSON.stringify(held)).toBe(200);
      expect(held.body).toEqual({ ok: true, value: 1 });

      const successor = await succeeding;
      expect(successor.ok, JSON.stringify(successor)).toBe(true);
      if (!successor.ok) return;
      const next = successor.active.manifest as LocalProcessResourceManifestV2;
      expect(next.token).not.toBe(manifest.token);
      const counted = await postNative(await endpointOf(successor), next, routeOf("holds"), {});
      expect(counted).toMatchObject({ status: 200, body: { value: 1 } });
    } finally {
      answer();
      await close(remote);
    }
    await expect(service.stop()).resolves.toMatchObject({ ok: true });
    await expect(inspectStoppedProject(project)).resolves.toMatchObject({
      data: { database: { kind: "sqlite", state: "stopped" } },
    });
    const direct = new DatabaseSync(join(project.karstDirectory, "runtime/sqlite"));
    expect(
      direct
        .prepare(`select title from holds`)
        .all()
        .map((row) => row.title),
    ).toEqual(["held"]);
    direct.close();
  }, 90_000);

  it("drops a removed field's column from the parent while the host serves", async () => {
    const { project, lease } = await projectFixture("sqlite");
    const service = sqliteLifecycle(
      project,
      lease,
      new MemoryProjectLifecycleStore(),
      await generationPorts(2),
    );
    const first = await service.reconcileAccepted(
      heldTransactionFirst,
      selectorFor(heldTransactionFirst),
    );
    expect(first.ok, JSON.stringify(first)).toBe(true);
    const removed = await service.reconcileAccepted(
      heldTransactionNoteRemoved,
      selectorFor(heldTransactionNoteRemoved),
    );
    expect(removed.ok, JSON.stringify(removed)).toBe(true);
    if (!removed.ok) return;
    const manifest = removed.active.manifest as LocalProcessResourceManifestV2;
    const selector = selectorFor(heldTransactionNoteRemoved);
    const snapshot: ProjectSnapshotV3 = Object.freeze({
      revision: 3,
      accepted: Object.freeze({
        acceptedRevisionId: selector.acceptedRevisionId,
        acceptedRecordId: selector.acceptedRecordId,
      }),
      head: selector.head,
      derivationContextId: `dc1_b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    });
    const cleanup = createRuntimeDatabaseCleanup({
      project,
      servedPublication: () => heldTransactionNoteRemoved,
      publicationAt: storedPublicationAt,
      host: {
        settleDecision: <T>(operation: (value: ProjectSnapshotV3 | null) => Promise<T>) =>
          operation(snapshot),
      },
      lifecycle: service,
      savedWorkspace: () =>
        Object.freeze({ revision: 1, acceptedVersionId: manifest.acceptedVersionId }),
    });
    await cleanup.recover();
    await cleanup.refresh();
    const plan = cleanup
      .status()
      .plans?.find(
        (candidate) =>
          candidate.entity === "holds" &&
          candidate.columns.some((column) => column.field === "note"),
      );
    expect(plan, JSON.stringify(cleanup.status())).toBeDefined();
    if (plan === undefined) return;
    const requested = await cleanup.request(plan.cleanupId);
    expect(requested).toMatchObject({ outcome: "confirmation-required" });
    if (requested.operationId === null) throw new Error("cleanup has no operation");
    await expect(cleanup.confirm(requested.operationId)).resolves.toMatchObject({
      outcome: "completed",
    });

    // The host served throughout, and the column is gone from the file it holds open.
    const direct = new DatabaseSync(join(project.karstDirectory, "runtime/sqlite"));
    expect(direct.prepare(`select name from pragma_table_info('holds')`).all()).not.toContainEqual({
      name: "note",
    });
    direct.close();
    await expect(
      postNative(await endpointOf(removed), manifest, routeOf("holds"), {}),
    ).resolves.toMatchObject({ status: 200, body: { value: 0 } });
  }, 90_000);

  it("attaches the database before preparing a first server's candidate early, so its activation adopts the Worker booted on SQLite's dialect and finds the shape planner the attach loaded", async () => {
    const child = await observeChildWorkCounters("");
    const plannerLoads = async () =>
      Object.fromEntries(
        Object.entries(await child.counts()).filter(([name]) => name.startsWith("db.shape.")),
      );
    try {
      const { project, lease } = await projectFixture("sqlite");
      const service = sqliteLifecycle(
        project,
        lease,
        new MemoryProjectLifecycleStore(),
        await generationPorts(2),
      );
      const opened = await service.reconcileAccepted(first, selectorFor(first));
      expect(opened.ok, JSON.stringify(opened)).toBe(true);
      if (!opened.ok) return;
      // A host with no database loads no shape planner.
      expect(await plannerLoads()).toEqual({});
      service.prepareEarlyCandidate(heldTransactionFirst);
      await expect
        .poll(async () => (await child.counts())["server-host.early.slot.prepared"], {
          timeout: 30_000,
        })
        .toBe(1);
      // Once the early preparation after the SQLite attach replied, the planner and Kit load,
      // before any shape commit.
      await expect
        .poll(plannerLoads, { timeout: 10_000 })
        .toEqual({ "db.shape.planner-loads": 1, "db.shape.sqlite-kit-loads": 1 });
      const saved = await service.reconcileAccepted(
        heldTransactionFirst,
        selectorFor(heldTransactionFirst),
      );
      expect(saved.ok, JSON.stringify(saved)).toBe(true);
      if (!saved.ok) return;
      const manifest = saved.active.manifest as LocalProcessResourceManifestV2;
      expect(manifest.token).toBe((opened.active.manifest as LocalProcessResourceManifestV2).token);
      await expect
        .poll(
          async () =>
            Object.fromEntries(
              Object.entries(await child.counts()).filter(
                ([name]) =>
                  name.startsWith("server-host.early.") || name === "server-host.database-attached",
              ),
            ),
          { timeout: 10_000 },
        )
        .toEqual({
          "server-host.database-attached": 1,
          "server-host.early.adopted": 1,
          "server-host.early.prepared": 1,
          "server-host.early.slot.prepared": 1,
          "server-host.early.slot.adopted": 1,
        });
      // The save's shape commit (it creates `holds`) used those loads.
      expect(await plannerLoads()).toEqual({
        "db.shape.planner-loads": 1,
        "db.shape.sqlite-kit-loads": 1,
      });
      // The adopted generation reads its collection through SQLite's dialect.
      await expect(
        postNative(await endpointOf(saved), manifest, routeOf("holds"), {}),
      ).resolves.toMatchObject({ status: 200, body: { value: 0 } });
      await service.stop();
    } finally {
      await child.close();
    }
  }, 120_000);

  it("attaches the database to a client-only host once, at a first server's preview or save, and creates no file before a write", async () => {
    const { project, lease } = await projectFixture("sqlite");
    const sqliteFile = join(project.karstDirectory, "runtime/sqlite");
    const work: Record<string, number> = {};
    const holder = globalThis as { __karstWorkSinkV1?: unknown };
    const previousSink = holder.__karstWorkSinkV1;
    holder.__karstWorkSinkV1 = {
      count(name: string, amount: number) {
        if (name.startsWith("project-service.database-attach"))
          work[name] = (work[name] ?? 0) + amount;
      },
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      const ports = await generationPorts(4);
      // The restarted host's command and reply lines, to send it an attach of another binding.
      let command: Writable | undefined;
      const commands: string[] = [];
      const replies: Record<string, unknown>[] = [];
      const launch: NonNullable<Parameters<typeof sqliteLifecycle>[4]>["dependencies"] = {
        launch: (input) => {
          const launched = realHostProcess(input);
          const activationCommand = new Transform({
            transform(chunk: Buffer, _encoding, callback) {
              commands.push(...chunk.toString("utf8").split("\n").filter(Boolean));
              callback(null, chunk);
            },
          });
          activationCommand.pipe(launched.activationCommand!);
          const carry = { text: "" };
          const activationReply = new Transform({
            transform(chunk: Buffer, _encoding, callback) {
              carry.text += chunk.toString("utf8");
              const complete = carry.text.split("\n");
              carry.text = complete.pop()!;
              replies.push(...complete.map((line) => JSON.parse(line) as Record<string, unknown>));
              callback(null, chunk);
            },
          });
          launched.activationReply!.pipe(activationReply);
          command = activationCommand;
          return { ...launched, activationCommand, activationReply };
        },
      };
      const open = async (withLaunch = false) => {
        const service = sqliteLifecycle(
          project,
          lease,
          new MemoryProjectLifecycleStore(),
          ports,
          withLaunch ? { dependencies: launch } : {},
        );
        const opened = await service.reconcileAccepted(first, selectorFor(first));
        expect(opened.ok, JSON.stringify(opened)).toBe(true);
        if (!opened.ok) throw new Error(opened.detail);
        const manifest = opened.active.manifest as LocalProcessResourceManifestV2;
        expect(manifest.resources.database).toEqual({ kind: "absent" });
        const basis = service.previewBasis(first);
        expect(basis).toMatchObject({ recordId: null });
        return { service, manifest, basis: basis! };
      };
      const opened = await open();
      const preview = (candidate: BoundProjectPublication, epoch: string) =>
        opened.service.applyPreview(candidate, {
          epoch,
          callId: `call-${epoch}`,
          basis: opened.basis,
        });
      // A candidate with a collection but no interpreted record boots no generation: the host
      // holds it, and nothing attaches.
      await expect(preview(heldTransactionFirst, "p0")).resolves.toMatchObject(NATIVE_HELD);
      expect(work["project-service.database-attach.preview"]).toBeUndefined();
      // A preview whose basis names no record and whose candidate has an interpreted record attaches
      // the database once, even with no collection or server operation (its code may reach the
      // database as it loads), so the host does not hold it `database-unprovisioned`; the lazy
      // file is created by no read.
      const recordOnly = await preview(interpretedFirst, "p0");
      expect(recordOnly).toMatchObject(ESM_HELD);
      expect(work["project-service.database-attach.preview"]).toBe(1);
      await expect(preview(interpretedCalled, "p0")).resolves.toMatchObject(ESM_HELD);
      expect(work["project-service.database-attach.preview"]).toBe(1);
      await expect(preview(interpretedCalled, "p0")).resolves.toMatchObject(ESM_HELD);
      expect(work["project-service.database-attach.preview"]).toBe(1);
      expect(work["project-service.database-attach.failed"]).toBeUndefined();
      await opened.service.abortPreview("p0");
      expect(existsSync(sqliteFile)).toBe(false);

      // An attach writes no manifest: a restart launches client-only again, with no file.
      await expect(opened.service.stop()).resolves.toMatchObject({ ok: true });
      const restarted = await open(true);
      expect(existsSync(sqliteFile)).toBe(false);

      // A client-only save on an attached host keeps it and writes nothing.
      await expect(
        restarted.service.applyPreview(interpretedCalled, {
          epoch: "p1",
          callId: "call-p1",
          basis: restarted.basis,
        }),
      ).resolves.toMatchObject(ESM_HELD);
      expect(work["project-service.database-attach.preview"]).toBe(2);
      await restarted.service.abortPreview("p1");
      // The host refuses an attach of another binding and keeps the one it attached.
      const attach = commands.find((line) => line.includes('"kind":"database-attach"'));
      if (attach === undefined) throw new Error("no database-attach line was written");
      const parsed = JSON.parse(attach) as { sqlite: { path: string } };
      const other = JSON.stringify({
        ...parsed,
        sqlite: { ...parsed.sqlite, path: `${parsed.sqlite.path}-other` },
      });
      await new Promise<void>((resolve, reject) =>
        command!.write(`${other}\n`, (error) => (error ? reject(error) : resolve())),
      );
      await expect
        .poll(() => replies.filter((line) => line["kind"] === "database-attached"), {
          timeout: 10_000,
        })
        .toEqual([
          { revision: 1, kind: "database-attached", ok: true },
          expect.objectContaining({
            ok: false,
            failure: expect.objectContaining({
              message: expect.stringContaining("attached another database"),
            }),
          }),
        ]);
      expect(existsSync(`${sqliteFile}-other`)).toBe(false);
      const clientOnly = await restarted.service.reconcileAccepted(second, selectorFor(second));
      expect(clientOnly.ok, JSON.stringify(clientOnly)).toBe(true);
      if (!clientOnly.ok) return;
      const clientManifest = clientOnly.active.manifest as LocalProcessResourceManifestV2;
      expect(clientManifest.token).toBe(restarted.manifest.token);
      expect(clientManifest.resources.database).toEqual({ kind: "absent" });
      expect(existsSync(sqliteFile)).toBe(false);

      // A collection save keeps the host on the attached database and writes its activation row.
      const server = await restarted.service.reconcileAccepted(
        heldTransactionFirst,
        selectorFor(heldTransactionFirst),
      );
      expect(server.ok, JSON.stringify(server)).toBe(true);
      if (!server.ok) return;
      const serverManifest = server.active.manifest as LocalProcessResourceManifestV2;
      expect(serverManifest.token).toBe(restarted.manifest.token);
      expect(serverManifest.resources.database).toMatchObject({ kind: "borrowed-sqlite" });
      // Attached by the preview: the save attaches nothing.
      expect(work["project-service.database-attach.save"]).toBeUndefined();
      expect(existsSync(sqliteFile)).toBe(true);
      await expect(
        new SqliteInfrastructure(project, SQLITE_TEST_INSTANCE).withDatabasePort((port) =>
          readProjectServiceAcceptedActivation(port, PRODUCTION_HOST_PROCESS_TENANT_ID),
        ),
      ).resolves.toMatchObject({
        acceptedSelector: {
          acceptedRecordId: selectorFor(heldTransactionFirst).acceptedRecordId,
        },
      });
      await expect(
        postNative(await endpointOf(server), serverManifest, routeOf("holds"), {}),
      ).resolves.toMatchObject({ status: 200, body: { value: 0 } });
    } finally {
      if (previousSink === undefined) delete holder.__karstWorkSinkV1;
      else holder.__karstWorkSinkV1 = previousSink;
    }
  }, 120_000);
});
