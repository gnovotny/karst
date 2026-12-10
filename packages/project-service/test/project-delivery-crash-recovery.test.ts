import { rm } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { NodeLocalProcessAdapter } from "../src/local-process-lifecycle.js";
import { ProjectPromotionWorker } from "../src/project-promotion.js";
import { openProjectAcceptedHistoryReadOnly } from "../src/accepted-history-read-only.js";
import type { RunningProjectService } from "../src/project-service.js";
import type { ProjectRuntimeDependencies, ProjectRuntimeState } from "../src/runtime.js";
import {
  HOME_PAGE,
  HOME_PAGE_PATH,
  historySourcedFixture,
  startHistorySourcedRuntime,
  submitSource,
  waitForServed,
  type HistorySourcedFixture,
} from "./history-sourced-fixture.js";

async function readHistory(selected: HistorySourcedFixture) {
  const history = await openProjectAcceptedHistoryReadOnly(selected.project);
  try {
    return {
      delivery: history.deliveryStatus(),
      delivered: history.newestDeliveredSelector()?.head.seq,
    };
  } finally {
    await history.close();
  }
}

it("restarts serving N whose activation row committed before its acknowledgement, then completes N; a database selector history lacks loses", async () => {
  // One history-sourced project and three starts over the same durable state. A restart first
  // delivers a pending head; only when that fails does promotion recovery serve the restart record.
  const selected = await historySourcedFixture({ opening: true });
  let service: RunningProjectService | undefined;
  const start = async (faults?: ProjectRuntimeDependencies["deliveryFaults"]) => {
    const started = await startHistorySourcedRuntime(selected, [], faults, undefined, undefined, {
      deliveryRetryBaseMs: 50,
    });
    service = started.service;
    return started.runtime;
  };
  const stop = async () => {
    await service!.close();
    service = undefined;
  };
  // What each restart's promotion recovery was handed, and whether a delivery had already
  // promoted (recovery then reopens nothing).
  const recovered: Array<{ seq: number; alreadyServing: boolean }> = [];
  const recover = ProjectPromotionWorker.prototype.recover;
  vi.spyOn(ProjectPromotionWorker.prototype, "recover").mockImplementation(function (
    this: ProjectPromotionWorker,
    ...args
  ) {
    recovered.push({ seq: args[0].selector.head.seq, alreadyServing: this.currentRecord !== null });
    return recover.apply(this, args);
  });
  const committedSeqs: Array<number | undefined> = [];
  let fabricate = false;
  const committed = NodeLocalProcessAdapter.prototype.committedActivation;
  vi.spyOn(NodeLocalProcessAdapter.prototype, "committedActivation").mockImplementation(
    async function (this: NodeLocalProcessAdapter) {
      const real = await committed.call(this);
      committedSeqs.push(real?.acceptedSelector.head.seq);
      if (!fabricate || real === null) return real;
      const { acceptedSelector } = real;
      return {
        ...real,
        acceptedSelector: {
          ...acceptedSelector,
          acceptedRecordId: `${acceptedSelector.acceptedRecordId}-absent`,
          head: { ...acceptedSelector.head, seq: acceptedSelector.head.seq + 1 },
        },
      };
    },
  );
  try {
    let crash = false;
    let runtime: ProjectRuntimeState = await start({
      async afterPromotion() {
        if (crash) throw new Error("injected crash before the delivery acknowledgement");
      },
    });
    await waitForServed(runtime, 0);
    // A collection gives the project a database shape, so each activation commits its row.
    const shaped = await submitSource(runtime, HOME_PAGE_PATH, HOME_PAGE("Shaped"), "shaped", [
      {
        path: "src/schema.ts",
        text:
          'import { collection } from "karst/db";\n\n' +
          'export const Tasks = collection("tasks", {\n  title: { type: "text", required: true },\n});\n',
      },
    ]);
    expect(shaped.kind, JSON.stringify(shaped)).toBe("accepted");
    await waitForServed(runtime, 1);
    // The crash point: N's promotion broadcast and its tail commit the activation row, and the
    // acknowledgement never lands.
    crash = true;
    const edited = await submitSource(runtime, HOME_PAGE_PATH, HOME_PAGE("N"), "crash-n");
    expect(edited.kind, JSON.stringify(edited)).toBe("accepted");
    await expect
      .poll(async () => (await runtime.status()).delivery, { timeout: 60_000 })
      .toMatchObject({ kind: "held", acceptedHead: { seq: 2 } });
    await stop();
    expect(await readHistory(selected)).toMatchObject({
      delivery: { kind: "pending", accepted: { head: { seq: 2 } } },
      delivered: 1,
    });

    // The database's committed activation (N) is newer than history's acknowledged N-1. The
    // restart's first delivery of pending N fails, so promotion recovery serves the restart
    // record first: N, not N-1. A retry then completes N's delivery.
    recovered.length = 0;
    committedSeqs.length = 0;
    let refuse = true;
    runtime = await start({
      async afterPublicationActivation() {
        if (refuse) throw new Error("injected restart delivery failure");
      },
    });
    await expect
      .poll(async () => (await runtime.status()).promotion, { timeout: 60_000 })
      .toMatchObject({ kind: "served", availability: "active", acceptedHead: { seq: 2 } });
    expect((await runtime.status()).delivery.kind).not.toBe("served");
    expect(committedSeqs).toEqual([2]);
    expect(recovered).toEqual([{ seq: 2, alreadyServing: false }]);
    refuse = false;
    await waitForServed(runtime, 2);
    await stop();
    expect(await readHistory(selected)).toMatchObject({
      delivery: { kind: "complete", accepted: { head: { seq: 2 } } },
      delivered: 2,
    });

    // A newer committed selector that history does not hold loses to the acknowledged record.
    recovered.length = 0;
    committedSeqs.length = 0;
    fabricate = true;
    runtime = await start();
    await waitForServed(runtime, 2);
    await expect
      .poll(async () => (await runtime.status()).promotion, { timeout: 60_000 })
      .toMatchObject({ kind: "served", availability: "active", acceptedHead: { seq: 2 } });
    expect(committedSeqs).toEqual([2]);
    expect(recovered).toEqual([{ seq: 2, alreadyServing: false }]);
  } finally {
    vi.restoreAllMocks();
    await service?.close();
    await rm(selected.root, { recursive: true, force: true });
  }
}, 180_000);
