// `holdEventLoopWhilePending`: a pending browser operation keeps the process alive on
// node-worker, whose event loop counts only timers and Node handles.
import { afterEach, describe, expect, it, vi } from "vitest";

import { holdEventLoopWhilePending } from "../src/index.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("holdEventLoopWhilePending", () => {
  it("holds one timer exactly while the operation is pending", async () => {
    vi.useFakeTimers();
    let settle!: (value: string) => void;
    const held = holdEventLoopWhilePending(
      new Promise<string>((resolve) => {
        settle = resolve;
      }),
    );
    expect(vi.getTimerCount()).toBe(1);
    settle("done");
    await expect(held).resolves.toBe("done");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("releases the hold when the operation rejects", async () => {
    vi.useFakeTimers();
    let fail!: (error: Error) => void;
    const held = holdEventLoopWhilePending(
      new Promise<never>((_, reject) => {
        fail = reject;
      }),
    );
    expect(vi.getTimerCount()).toBe(1);
    fail(new Error("refused"));
    await expect(held).rejects.toThrow("refused");
    expect(vi.getTimerCount()).toBe(0);
  });
});
