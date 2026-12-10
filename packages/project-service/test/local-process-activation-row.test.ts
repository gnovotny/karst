import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Transform } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { nodeProcessLauncher } from "@karst/os/node";
import { readProjectServiceAcceptedActivation } from "@karst/app-host/project-database";
import {
  MemoryProjectLifecycleStore,
  launchProjectServiceHostChild,
  type LocalProcessResourceManifestV2,
  type LaunchedLocalProcess,
} from "../src/local-process-lifecycle.js";
import type { BoundProjectPublication } from "../src/publication-store.js";
import { connectBorrowedPGlite } from "../src/pglite-transport.js";
import {
  bindingFor,
  first,
  lifecycle,
  nativeFirst,
  nativeSecond,
  nativeArtifactOf,
  pgliteLifecycle,
  ports,
  projectFixture,
  retainedCounterFirst,
  retainedCounterSuccessor,
  retainedCounterNext,
  second,
  selectorFor,
  useLocalProcessSuite,
} from "./local-process-fixture.js";

useLocalProcessSuite([
  "first",
  "second",
  "retainedCounterFirst",
  "retainedCounterSuccessor",
  "retainedCounterNext",
  "nativeFirst",
  "nativeSecond",
]);

describe("live successor activation row", () => {
  it.each(["row-retry", "row-advance", "tail-retry", "boot-tail-retry"] as const)(
    "preserves the resident image across %s",
    async (action) => {
      // Each case needs a fresh database for its row-write or post-ack persistence failure.
      const { project, lease } = await projectFixture();
      const [port] = await ports(1);
      let launches = 0;
      const receipts: Array<{
        hostIncarnation: string;
        execution: { instanceId: string; kind: string; stateReset?: unknown };
      }> = [];
      const state = new MemoryProjectLifecycleStore();
      const service = pgliteLifecycle(project, lease, state, () => port!, {
        processDependencies: {
          launch: (input) => {
            launches += 1;
            const host = launchProjectServiceHostChild(nodeProcessLauncher, input);
            let pending = "";
            host.activationReply!.on("data", (chunk: Buffer) => {
              pending += chunk.toString("utf8");
              const lines = pending.split("\n");
              pending = lines.pop()!;
              for (const line of lines) {
                const reply = JSON.parse(line) as { receipt?: (typeof receipts)[number] };
                if (reply.receipt !== undefined) receipts.push(reply.receipt);
              }
            });
            return host;
          },
        },
      });
      const bootRetry = action === "boot-tail-retry";
      const rowFailure = action === "row-retry" || action === "row-advance";
      const opening = await service.reconcileAccepted(
        retainedCounterFirst,
        selectorFor(retainedCounterFirst),
        undefined,
        bootRetry,
      );
      expect(opening.ok, JSON.stringify(opening)).toBe(true);
      if (!opening.ok) return;
      service.settleBroadcast!(opening.active, { broadcast: true });
      const boot = opening.active.manifest as LocalProcessResourceManifestV2;
      const pglite = boot.pglite!;
      const database = await connectBorrowedPGlite({
        ...pglite,
        socketPath: resolve(project.root, pglite.socketPath),
      });
      const activate = async (selected: BoundProjectPublication = retainedCounterSuccessor) => {
        const result = await service.reconcileAccepted(
          selected,
          selectorFor(selected),
          undefined,
          true,
        );
        expect(result.ok, JSON.stringify(result)).toBe(true);
        if (!result.ok || result.tail === undefined)
          throw new Error("missing live activation tail");
        service.settleBroadcast!(result.active, { broadcast: true });
        return {
          active: result.active,
          manifest: result.active.manifest as LocalProcessResourceManifestV2,
          tail: result.tail,
        };
      };
      const counter = async () => {
        const route = nativeArtifactOf(retainedCounterFirst).routes.find(
          (candidate) =>
            candidate.handler.kind === "module" && candidate.handler.export === "counter",
        );
        if (route === undefined) throw new Error("counter route missing");
        const response = await fetch(`http://127.0.0.1:${port}/${route.path}`, {
          method: "POST",
          headers: { authorization: `Bearer ${boot.token}`, "content-type": "application/json" },
          body: "{}",
        });
        return response.json();
      };
      try {
        expect(await counter()).toMatchObject({ ok: true, value: 1 });
        if (rowFailure) {
          await database.port.transaction((session) =>
            session.execute({
              sql: "ALTER TABLE karst.version_activations ADD CONSTRAINT test_refuse_row CHECK (false) NOT VALID",
              params: [],
              result: "affected-rows",
            }),
          );
        }
        const candidate = bootRetry
          ? { active: opening.active, manifest: boot, tail: opening.tail! }
          : await activate();
        expect(candidate.active.readiness.evidence).toMatchObject(
          bootRetry ? { httpStatus: 200 } : { basis: "activation-reply" },
        );
        if (!rowFailure) {
          await candidate.tail.waitForActivationRow();
          const failure = new Error("injected post-ack lifecycle persistence failure");
          const persist = vi.spyOn(state, "write").mockRejectedValueOnce(failure);
          try {
            await expect(candidate.tail.persist()).rejects.toBe(failure);
          } finally {
            persist.mockRestore();
          }
        } else {
          await candidate.tail.persist();
          await candidate.tail.retire();
          await expect(candidate.tail.waitForActivationRow()).rejects.toMatchObject({
            code: expect.stringMatching(/^KST_[A-Z0-9_]+$/u),
            candidateDisposition: "permanent",
          });
        }
        expect(() => service.assertActivationCurrent!(candidate.manifest)).not.toThrow();
        expect(launches).toBe(1);
        expect(await counter()).toMatchObject({ ok: true, value: 2 });
        const durablePredecessor =
          action === "tail-retry" ? retainedCounterSuccessor : retainedCounterFirst;
        expect(
          (await readProjectServiceAcceptedActivation(database.port, "project-session"))
            ?.acceptedSelector,
        ).toEqual(selectorFor(durablePredecessor));
        if (rowFailure) {
          await database.port.transaction((session) =>
            session.execute({
              sql: "ALTER TABLE karst.version_activations DROP CONSTRAINT test_refuse_row",
              params: [],
              result: "affected-rows",
            }),
          );
        }
        const selected = bootRetry
          ? retainedCounterFirst
          : action === "row-advance"
            ? retainedCounterNext
            : retainedCounterSuccessor;
        const retried = await activate(selected);
        await retried.tail.waitForActivationRow();
        await retried.tail.persist();
        await retried.tail.retire();
        expect(retried.manifest.token).toBe(boot.token);
        expect(launches).toBe(1);
        expect(retried.manifest.predecessor?.publication).toEqual(bindingFor(durablePredecessor));
        expect(
          (await readProjectServiceAcceptedActivation(database.port, "project-session"))
            ?.acceptedSelector,
        ).toEqual(selectorFor(selected));
        if (action !== "row-advance") {
          expect(receipts).toHaveLength(bootRetry ? 1 : 2);
          // One process owns the host incarnation; an exact retry also retains its execution instance.
          if (!bootRetry) {
            expect(receipts[1]!.hostIncarnation).toBe(receipts[0]!.hostIncarnation);
            expect(receipts[1]!.execution.instanceId).toBe(receipts[0]!.execution.instanceId);
          }
          expect(receipts.at(-1)!.execution.kind).toBe("reused");
          expect(receipts.at(-1)!.execution.stateReset).toBeUndefined();
          expect(await counter()).toMatchObject({ ok: true, value: 3 });
        } else {
          const rows = await database.port.transaction((session) =>
            session.execute({
              sql: 'SELECT "acceptedRecordId" FROM karst.version_activations ORDER BY "activatedSeq"',
              params: [],
              result: "rows",
            }),
          );
          expect(rows.rows).toEqual([
            { acceptedRecordId: selectorFor(retainedCounterFirst).acceptedRecordId },
            { acceptedRecordId: selectorFor(retainedCounterNext).acceptedRecordId },
          ]);
          await expect(
            service.reconcileHistorical(
              retainedCounterSuccessor,
              selectorFor(retainedCounterSuccessor),
              undefined,
              true,
            ),
          ).resolves.toMatchObject({
            ok: false,
            code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
            detail:
              "KST_DATABASE_EXECUTION_FAILED: historical view has no exact realized activation",
          });
        }
      } finally {
        await database.close();
        await service.stop();
      }
    },
  );

  it.each(["close", "timeout", "malformed", "mismatch"] as const)(
    "recovers the served predecessor after row acknowledgement %s",
    async (fault) => {
      // Each case invalidates its host's row channel and therefore owns a fresh host.
      const { project, lease } = await projectFixture();
      const [port] = await ports(1);
      const hosts: LaunchedLocalProcess[] = [];
      let rowSent!: () => void;
      const rowObserved = new Promise<void>((resolve) => {
        rowSent = resolve;
      });
      let withheldRow: Record<string, unknown> | undefined;
      let replyStream: Transform | undefined;
      const service = lifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!, {
        readinessTimeoutMs: 5_000,
        dependencies: {
          launch: (input) => {
            const host = launchProjectServiceHostChild(nodeProcessLauncher, input);
            let pending = "";
            const activationReply = new Transform({
              transform(chunk: Buffer, _encoding, callback) {
                pending += chunk.toString("utf8");
                const lines = pending.split("\n");
                pending = lines.pop()!;
                for (const line of lines) {
                  const row = JSON.parse(line) as Record<string, unknown>;
                  if (row.kind === "activation-row") {
                    withheldRow = row;
                    rowSent();
                  } else this.push(`${line}\n`);
                }
                callback();
              },
            });
            if (hosts.length === 0) replyStream = activationReply;
            host.activationReply!.on("error", (error) => activationReply.destroy(error));
            host.activationReply!.pipe(activationReply);
            const intercepted = { ...host, activationReply };
            hosts.push(intercepted);
            return intercepted;
          },
        },
      });
      const opening = await service.reconcileAccepted(first, selectorFor(first));
      expect(opening.ok, JSON.stringify(opening)).toBe(true);
      if (!opening.ok) return;
      service.settleBroadcast!(opening.active, { broadcast: true });
      const candidate = await service.reconcileAccepted(
        second,
        selectorFor(second),
        undefined,
        true,
      );
      expect(candidate.ok, JSON.stringify(candidate)).toBe(true);
      if (!candidate.ok || candidate.tail === undefined)
        throw new Error("missing live activation tail");
      await rowObserved;
      if (fault === "close") replyStream!.destroy();
      if (fault === "malformed") replyStream!.push("not-json\n");
      if (fault === "mismatch")
        replyStream!.push(`${JSON.stringify({ ...withheldRow, generation: -1 })}\n`);
      await expect(candidate.tail.waitForActivationRow()).rejects.toMatchObject({
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
      });
      expect(() => service.assertActivationCurrent!(candidate.active.manifest)).toThrow();
      await service.recoverHostLoss!();
      expect(await service.inspect()).toMatchObject({
        ok: true,
        status: "active",
        active: { publication: bindingFor(first) },
      });
      expect(hosts).toHaveLength(2);
    },
  );

  it("activates the next successor on the database's latest row after a relaunch that wrote none", async () => {
    // Fresh database and hosts: the successor's row commits, its message is withheld and the
    // host is lost; recovery relaunches the served predecessor, whose row already exists.
    const { project, lease } = await projectFixture();
    const available = await ports(2);
    const portOf = new Map<number, number>();
    let rowSent!: () => void;
    const rowObserved = new Promise<void>((resolve) => {
      rowSent = resolve;
    });
    let replyStream: Transform | undefined;
    const service = pgliteLifecycle(
      project,
      lease,
      new MemoryProjectLifecycleStore(),
      (generation) => {
        if (!portOf.has(generation)) portOf.set(generation, available[portOf.size % 2]!);
        return portOf.get(generation)!;
      },
      {
        processDependencies: {
          launch: (input) => {
            const host = launchProjectServiceHostChild(nodeProcessLauncher, input);
            if (replyStream !== undefined) return host;
            let pending = "";
            replyStream = new Transform({
              transform(chunk: Buffer, _encoding, callback) {
                pending += chunk.toString("utf8");
                const lines = pending.split("\n");
                pending = lines.pop()!;
                for (const line of lines) {
                  if ((JSON.parse(line) as { kind?: unknown }).kind === "activation-row") rowSent();
                  else this.push(`${line}\n`);
                }
                callback();
              },
            });
            const activationReply = replyStream;
            host.activationReply!.on("error", (error) => activationReply.destroy(error));
            host.activationReply!.pipe(activationReply);
            return { ...host, activationReply };
          },
        },
      },
    );
    const opening = await service.reconcileAccepted(
      retainedCounterFirst,
      selectorFor(retainedCounterFirst),
    );
    expect(opening.ok, JSON.stringify(opening)).toBe(true);
    if (!opening.ok) return;
    service.settleBroadcast!(opening.active, { broadcast: true });
    const candidate = await service.reconcileAccepted(
      retainedCounterSuccessor,
      selectorFor(retainedCounterSuccessor),
      undefined,
      true,
    );
    expect(candidate.ok, JSON.stringify(candidate)).toBe(true);
    if (!candidate.ok || candidate.tail === undefined)
      throw new Error("missing live activation tail");
    await rowObserved;
    replyStream!.destroy();
    await expect(candidate.tail.waitForActivationRow()).rejects.toMatchObject({
      code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
    });
    await service.recoverHostLoss!();
    expect(await service.inspect()).toMatchObject({
      ok: true,
      status: "active",
      active: { publication: bindingFor(retainedCounterFirst) },
    });
    // The relaunch found its row and wrote none: the database's latest is still the successor.
    const boot = opening.active.manifest as LocalProcessResourceManifestV2;
    const database = await connectBorrowedPGlite({
      ...boot.pglite!,
      socketPath: resolve(project.root, boot.pglite!.socketPath),
    });
    try {
      expect(
        (await readProjectServiceAcceptedActivation(database.port, "project-session"))
          ?.acceptedSelector,
      ).toEqual(selectorFor(retainedCounterSuccessor));
    } finally {
      await database.close();
    }
    const next = await service.reconcileAccepted(
      retainedCounterNext,
      selectorFor(retainedCounterNext),
      undefined,
      true,
    );
    expect(next.ok, JSON.stringify(next)).toBe(true);
    if (!next.ok) return;
    expect(
      (next.active.manifest as LocalProcessResourceManifestV2).predecessor?.publication,
    ).toEqual(bindingFor(retainedCounterSuccessor));
  });

  it("refuses a live shape successor whose shape commit fails while its Worker is prepared, then admits it", async () => {
    // Fresh database: the case makes the successor's shape commit fail.
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    let launches = 0;
    const receipts: Array<{ versionId: string; execution: { kind: string } }> = [];
    const service = pgliteLifecycle(
      project,
      lease,
      new MemoryProjectLifecycleStore(),
      () => port!,
      {
        processDependencies: {
          launch: (input) => {
            launches += 1;
            const host = launchProjectServiceHostChild(nodeProcessLauncher, input);
            let pending = "";
            host.activationReply!.on("data", (chunk: Buffer) => {
              pending += chunk.toString("utf8");
              const lines = pending.split("\n");
              pending = lines.pop()!;
              for (const line of lines) {
                const reply = JSON.parse(line) as { receipt?: (typeof receipts)[number] };
                if (reply.receipt !== undefined) receipts.push(reply.receipt);
              }
            });
            return host;
          },
        },
      },
    );
    const opening = await service.reconcileAccepted(nativeFirst, selectorFor(nativeFirst));
    expect(opening.ok, JSON.stringify(opening)).toBe(true);
    if (!opening.ok) return;
    service.settleBroadcast!(opening.active, { broadcast: true });
    const boot = opening.active.manifest as LocalProcessResourceManifestV2;
    const database = await connectBorrowedPGlite({
      ...boot.pglite!,
      socketPath: resolve(project.root, boot.pglite!.socketPath),
    });
    const refuseRow = (sql: string) =>
      database.port.transaction((session) =>
        session.execute({ sql, params: [], result: "affected-rows" }),
      );
    const taskColumns = async () =>
      (
        await database.port.transaction((session) =>
          session.execute({
            sql: "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'task' ORDER BY column_name",
            params: [],
            result: "rows",
          }),
        )
      ).rows.map((row) => (row as { column_name: string }).column_name);
    const health = async () =>
      (
        await fetch(`http://127.0.0.1:${port}/health`, {
          headers: { authorization: `Bearer ${boot.token}` },
        })
      ).json();
    try {
      const before = await taskColumns();
      // The shape commit writes its activation row in the DDL's transaction.
      await refuseRow(
        "ALTER TABLE karst.version_activations ADD CONSTRAINT test_refuse_row CHECK (false) NOT VALID",
      );
      const failed = await service.reconcileAccepted(
        nativeSecond,
        selectorFor(nativeSecond),
        undefined,
        true,
      );
      expect(failed, JSON.stringify(failed)).toMatchObject({
        ok: false,
        reason: "candidate-failed",
        priorActiveRetained: true,
        sourceDiagnostic: { code: "KST_DATABASE_EXECUTION_FAILED" },
      });
      expect(launches).toBe(1);
      // No successor reply carried a receipt: nothing was published.
      expect(receipts).toEqual([]);
      // The prepared Worker's generation was removed with it; the predecessor's remains.
      const generations = (
        await readdir(join(project.karstDirectory, "runtime", "application"), { recursive: true })
      ).filter((path) => /module-executor\/generation-[^/]+$/u.test(path));
      expect(generations).toHaveLength(1);
      expect(await health()).toMatchObject({ serving: nativeFirst.receipt.versionId });
      expect(await taskColumns()).toEqual(before);
      await refuseRow("ALTER TABLE karst.version_activations DROP CONSTRAINT test_refuse_row");
      const retried = await service.reconcileAccepted(
        nativeSecond,
        selectorFor(nativeSecond),
        undefined,
        true,
      );
      expect(retried.ok, JSON.stringify(retried)).toBe(true);
      expect(launches).toBe(1);
      expect(receipts.at(-1)).toMatchObject({
        versionId: nativeSecond.receipt.versionId,
        execution: { kind: "created" },
      });
      expect(await health()).toMatchObject({ serving: nativeSecond.receipt.versionId });
      expect(await taskColumns()).toContain("priority");
    } finally {
      await database.close();
      await service.stop();
    }
  });

  it("reports unavailable if the replacement host dies during recovery", async () => {
    // Fresh state is required: this case kills both the original and its replacement host.
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const hosts: LaunchedLocalProcess[] = [];
    const service = lifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!, {
      dependencies: {
        launch: (input) => {
          const host = launchProjectServiceHostChild(nodeProcessLauncher, input);
          hosts.push(host);
          return host;
        },
        checkpoint: async (point) => {
          if (hosts.length === 2 && point === "readiness-accepted") {
            hosts[1]!.child.kill("SIGKILL");
            await hosts[1]!.child.exit;
          }
        },
      },
    });
    const opening = await service.reconcileAccepted(first, selectorFor(first));
    expect(opening.ok, JSON.stringify(opening)).toBe(true);
    if (!opening.ok) return;
    service.settleBroadcast!(opening.active, { broadcast: true });
    const next = await service.reconcileAccepted(second, selectorFor(second));
    expect(next.ok, JSON.stringify(next)).toBe(true);
    hosts[0]!.child.kill("SIGKILL");
    await hosts[0]!.child.exit;
    await service.recoverHostLoss!();
    expect(await service.inspect()).toMatchObject({
      ok: false,
      code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
      candidateDisposition: "permanent",
    });
    expect(hosts).toHaveLength(2);
  });
});
