import { describe, expect, it } from "vitest";
import { createProjectUiDeliveryQueue } from "../src/project-ui-delivery-queue";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe("document UI delivery order", () => {
  it("coalesces two settlements during a painted refresh and never paints the older snapshot last", async () => {
    const queue = createProjectUiDeliveryQueue();
    const finishA = deferred();
    const startedA = deferred();
    const trace: string[] = [];
    const first = queue.enqueue({
      kind: "refresh",
      imageId: "A",
      snapshot: 1,
      async run(context) {
        context.markApplicationStarted();
        trace.push("A1:first-record");
        startedA.resolve();
        await finishA.promise;
        context.assertCurrent();
        trace.push("A1:complete");
        return "committed";
      },
    });
    await startedA.promise;
    const second = queue.enqueue({
      kind: "refresh",
      imageId: "A",
      snapshot: 2,
      async run() {
        trace.push("A2:paint");
        return "committed";
      },
    });
    const newest = queue.enqueue({
      kind: "refresh",
      imageId: "A",
      snapshot: 3,
      async run(context) {
        context.markApplicationStarted();
        trace.push("A3:paint");
        return "committed";
      },
    });
    expect(await second).toBe("superseded");
    expect(trace).toEqual(["A1:first-record"]);
    finishA.resolve();
    expect(await first).toBe("superseded");
    expect(await newest).toBe("committed");
    expect(trace).toEqual(["A1:first-record", "A1:complete", "A3:paint"]);
  });

  it("waits for an A refresh to close before B promotion and drops pending A work", async () => {
    const queue = createProjectUiDeliveryQueue();
    const finishA = deferred();
    const startedA = deferred();
    const trace: string[] = [];
    const refresh = queue.enqueue({
      kind: "refresh",
      imageId: "A",
      snapshot: 1,
      async run(context) {
        context.markApplicationStarted();
        trace.push("A:paint");
        startedA.resolve();
        await finishA.promise;
        context.assertCurrent();
        trace.push("A:complete");
        return "committed";
      },
    });
    await startedA.promise;
    const obsolete = queue.enqueue({
      kind: "refresh",
      imageId: "A",
      snapshot: 2,
      async run() {
        trace.push("A:obsolete");
        return "committed";
      },
    });
    const promotion = queue.enqueue({
      kind: "promotion",
      predecessorImageId: "A",
      async run(context) {
        context.markApplicationStarted();
        trace.push("B:paint");
        return "committed";
      },
    });
    expect(await obsolete).toBe("superseded");
    expect(trace).toEqual(["A:paint"]);
    finishA.resolve();
    expect(await refresh).toBe("superseded");
    expect(await promotion).toBe("committed");
    expect(trace).toEqual(["A:paint", "A:complete", "B:paint"]);
    expect(
      await queue.enqueue({
        kind: "refresh",
        imageId: "A",
        snapshot: 3,
        async run() {
          trace.push("A:late");
          return "committed";
        },
      }),
    ).toBe("superseded");
    expect(trace).not.toContain("A:late");
  });

  it("drains a painted stream before controlled navigation and retires its epoch", async () => {
    const queue = createProjectUiDeliveryQueue();
    const finish = deferred();
    const started = deferred();
    let context!: Parameters<Parameters<typeof queue.enqueue>[0]["run"]>[0];
    const active = queue.enqueue({
      kind: "refresh",
      imageId: "A",
      snapshot: 1,
      async run(value) {
        context = value;
        value.markApplicationStarted();
        started.resolve();
        await finish.promise;
        value.assertCurrent();
        return "committed";
      },
    });
    await started.promise;
    const drain = queue.drainForNavigation();
    let drained = false;
    void drain.then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);
    finish.resolve();
    expect(await active).toBe("committed");
    await drain;
    expect(drained).toBe(true);
    expect(() => context.assertCurrent()).toThrow("retired");
  });
});
