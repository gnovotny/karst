// The page's end of a Worker's stdio (`host/console.ts`): what a reader receives once the Worker ended.
import { afterEach, describe, expect, it, vi } from "vitest";

import { Console } from "../src/node/host/console";

afterEach(() => {
  vi.useRealTimers();
});

describe("browser-node Console", () => {
  it("ends stdout only after a slow reader took every byte written before the end", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const console = new Console(false);
    const chunk = new Uint8Array(16 * 1024).fill(120);
    for (let index = 0; index < 64; index += 1) console.writeStdio(1, chunk);
    const closed = console.closeStdio();
    // Far past any teardown bound: nothing may cut the queued writes off.
    await vi.advanceTimersByTimeAsync(10_000);
    let bytes = 0;
    for (const reader = console.stdout.getReader(); ;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
    }
    expect(bytes).toBe(64 * 16 * 1024);
    await closed;
  });
});
