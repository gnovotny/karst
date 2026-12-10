/**
 * A fresh opening's warm list starts once its owner reports the start (`startReported`) and the
 * gate has then been quiet for `WARM_WORK_QUIET_MS`: never while the report is pending, after an
 * edit already in flight, once, and not at all when the service closes during the wait. One
 * SQLite runtime per case, opened from a starter as `karst start` opens it.
 */
import { rm } from "node:fs/promises";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import * as warmWork from "../src/warm-work.js";
import type { ProjectRuntimeState } from "../src/runtime.js";
import {
  HOME_PAGE,
  HOME_PAGE_PATH,
  historySourcedFixture,
  startHistorySourcedRuntime,
  submitSource,
  waitForServed,
  type HistorySourcedFixture,
} from "./history-sourced-fixture.js";

/** When each warm list started. */
const warmStarts: number[] = [];
const runWarmWork = warmWork.runWarmWorkV1;
vi.spyOn(warmWork, "runWarmWorkV1").mockImplementation((...input) => {
  warmStarts.push(performance.now());
  return runWarmWork(...input);
});

/** `milestone.warm-ready` marks: one per warm list that finished. */
let warmReady = 0;
const sink = globalThis as { __karstWorkSinkV1?: unknown };
sink.__karstWorkSinkV1 = {
  count: () => {},
  span: () => {},
  mark: (name: string) => {
    if (name === "milestone.warm-ready") warmReady += 1;
  },
};
afterAll(() => {
  delete sink.__karstWorkSinkV1;
});

let fixture: HistorySourcedFixture | undefined;
let started: Awaited<ReturnType<typeof startHistorySourcedRuntime>> | undefined;
afterEach(async () => {
  await started?.service.close();
  started = undefined;
  if (fixture !== undefined) await rm(fixture.root, { recursive: true, force: true });
  fixture = undefined;
  warmStarts.length = 0;
  warmReady = 0;
});

/** A fresh opening whose start report the caller settles. */
async function open(): Promise<{ runtime: ProjectRuntimeState; report: () => void }> {
  let report!: () => void;
  const startReported = new Promise<void>((resolve) => {
    report = resolve;
  });
  fixture = await historySourcedFixture({ opening: true });
  started = await startHistorySourcedRuntime(fixture, [], undefined, undefined, undefined, {
    startReported,
  });
  await waitForServed(started.runtime, 0);
  return { runtime: started.runtime, report };
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it("starts the warm list once, after the report and an edit already in flight", async () => {
  const { runtime, report } = await open();
  // Served, authoring-ready and quiet: the pending report alone holds the list.
  await pause(3 * warmWork.WARM_WORK_QUIET_MS);
  expect(warmStarts).toEqual([]);
  expect(warmReady).toBe(0);

  // An edit in flight when the report settles runs first; the list waits out the quiet period.
  const edit = submitSource(runtime, HOME_PAGE_PATH, HOME_PAGE("EDITED"), "edit-before-warm");
  report();
  expect((await edit).kind).toBe("accepted");
  const editDone = performance.now();
  expect(warmStarts).toEqual([]);
  await vi.waitFor(() => expect(warmStarts).toHaveLength(1), { timeout: 30_000, interval: 20 });
  expect(warmStarts[0]!).toBeGreaterThanOrEqual(editDone);
  await vi.waitFor(() => expect(warmReady).toBe(1), { timeout: 60_000, interval: 50 });
  await waitForServed(runtime, 1);
  await pause(3 * warmWork.WARM_WORK_QUIET_MS);
  expect(warmStarts).toHaveLength(1);
  expect(warmReady).toBe(1);
}, 300_000);

it("starts nothing when the service closes while the report is pending", async () => {
  const { report } = await open();
  await started!.service.close();
  started = undefined;
  report();
  await pause(3 * warmWork.WARM_WORK_QUIET_MS);
  expect(warmStarts).toEqual([]);
  expect(warmReady).toBe(0);
}, 300_000);
