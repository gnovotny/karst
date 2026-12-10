import { afterEach, expect, it } from "vitest";
import type { WorkSinkV1 } from "@karst/crypto/work";
import { projectStageTimings } from "../src/project-stage-timings.js";

const SINK = "__karstWorkSinkV1";
afterEach(() => {
  delete (globalThis as Record<string, unknown>)[SINK];
});

it("accounts repeated stages and terminal failures without mutating prior receipts", async () => {
  let now = 0;
  const timings = projectStageTimings<"prepare" | "gate">(() => now);
  await timings.measure("prepare", async () => {
    now += 3;
  });
  const before = timings.snapshot();
  await expect(
    timings.measure("gate", async () => {
      now += 7;
      throw new Error("refused");
    }),
  ).rejects.toThrow("refused");
  const stop = timings.start("prepare");
  now += 2;
  expect(timings.snapshot()).toEqual({ prepare: 5, gate: 7 });
  stop();
  stop();
  now += 10;
  expect(timings.snapshot()).toEqual({ prepare: 5, gate: 7 });
  expect(before).toEqual({ prepare: 3 });
});

it("reports each closed stage to an installed work sink under its observed prefix", async () => {
  const spans: [string, number][] = [];
  const sink: WorkSinkV1 = {
    count: () => {},
    mark: () => {},
    span: (name, ms) => {
      spans.push([name, ms]);
    },
  };
  Object.defineProperty(globalThis, SINK, { value: sink, configurable: true });
  let now = 0;
  const observed = projectStageTimings<"prepare">(() => now, "gate.prepare");
  await observed.measure("prepare", async () => {
    now += 4;
  });
  const unobserved = projectStageTimings<"prepare">(() => now);
  await unobserved.measure("prepare", async () => {
    now += 9;
  });
  expect(spans).toEqual([["gate.prepare.prepare", 4]]);
});
