import { afterEach, describe, expect, it } from "vitest";

import {
  REUSE_ASSERT_GLOBAL,
  reuseAssertEnabled,
  workCount,
  workEnd,
  workMark,
  workObserved,
  workSpan,
  workStart,
  workTimed,
  workTimedAsync,
  type WorkSinkV1,
} from "../src/work";

const SINK = "__karstWorkSinkV1";

function install(): { calls: unknown[][] } {
  const calls: unknown[][] = [];
  const sink: WorkSinkV1 = {
    count: (...args) => {
      calls.push(["count", ...args]);
    },
    span: (name, ms) => {
      calls.push(["span", name, typeof ms]);
    },
    mark: (...args) => {
      calls.push(["mark", ...args]);
    },
  };
  Object.defineProperty(globalThis, SINK, { value: sink, configurable: true });
  return { calls };
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>)[SINK];
});

describe("work counters", () => {
  it("record nothing and read no clock without a harness sink", () => {
    expect(workObserved()).toBe(false);
    expect(workStart()).toBeUndefined();
    workCount("ignored", 3);
    workEnd("ignored", workStart());
    workMark("ignored");
    workSpan("ignored", 4);
    expect(workTimed("ignored", () => 7)).toBe(7);
  });

  it("forward counts, spans and marks to an installed sink", async () => {
    const { calls } = install();
    expect(workObserved()).toBe(true);
    workCount("a");
    workCount("a.bytes", 12);
    workEnd("b", workStart());
    expect(await workTimedAsync("c", async () => "done")).toBe("done");
    expect(() =>
      workTimed("d", () => {
        throw new Error("thrown");
      }),
    ).toThrow("thrown");
    workMark("e", { versionId: "v1" });
    workSpan("f", 4);
    expect(calls).toEqual([
      ["count", "a", 1],
      ["count", "a.bytes", 12],
      ["span", "b", "number"],
      ["span", "c", "number"],
      ["span", "d", "number"],
      ["mark", "e", { versionId: "v1" }],
      ["span", "f", "number"],
    ]);
  });
});

describe("reuse audits", () => {
  it("run under KARST_REUSE_ASSERT=assert or, in a page without process.env, the page global", () => {
    const env = process.env["KARST_REUSE_ASSERT"];
    const page = globalThis as Record<string, unknown>;
    try {
      process.env["KARST_REUSE_ASSERT"] = "assert";
      expect(reuseAssertEnabled()).toBe(true);
      delete process.env["KARST_REUSE_ASSERT"];
      expect(reuseAssertEnabled()).toBe(false);
      page[REUSE_ASSERT_GLOBAL] = "assert";
      expect(reuseAssertEnabled()).toBe(true);
    } finally {
      delete page[REUSE_ASSERT_GLOBAL];
      if (env === undefined) delete process.env["KARST_REUSE_ASSERT"];
      else process.env["KARST_REUSE_ASSERT"] = env;
    }
  });
});
