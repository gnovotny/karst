import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChangeRead } from "@karst/server-operation/query";

import {
  createQueryRefreshBindingRegistry,
  type QueryReadDependency,
} from "../src/query-refresh-binding.js";
import { createQueryRefreshRecovery } from "../src/query-refresh-recovery.js";
import { queryTransportFailure } from "../src/query-wire.js";
import {
  authorizedSelect,
  commitTaskWrite,
  CURSOR_STREAM_ID,
  openPersistentPgliteRecovery,
  recoveryIdentity,
  removeRecoveryDataDir,
  reopenPersistentPgliteRecovery,
  TASK_ID_TWO,
  TASK_QUERY,
  type RecoveryHarness,
} from "./query-refresh-recovery-support.js";
import { waitUntil } from "./query-refresh-production-support.js";

const harnesses: RecoveryHarness[] = [];
const dataDirs = new Set<string>();

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
  for (const dataDir of dataDirs) await removeRecoveryDataDir(dataDir);
  dataDirs.clear();
});

const FACT_READ: ChangeRead = Object.freeze({
  type: "incremental",
  head: { streamId: CURSOR_STREAM_ID, position: "1" },
  floor: { streamId: CURSOR_STREAM_ID, position: "0" },
  groups: Object.freeze([
    Object.freeze({
      cursor: { streamId: CURSOR_STREAM_ID, position: "1" },
      facts: Object.freeze([Object.freeze({ kind: "row" as const, table: "task" })]),
    }),
  ]),
});

const UNKNOWN_READS: QueryReadDependency = Object.freeze({ kind: "unknown" });

const SHAPE_FENCE_READ: ChangeRead = Object.freeze({
  type: "incremental",
  head: { streamId: CURSOR_STREAM_ID, position: "1" },
  floor: { streamId: CURSOR_STREAM_ID, position: "0" },
  groups: Object.freeze([
    Object.freeze({
      cursor: { streamId: CURSOR_STREAM_ID, position: "1" },
      facts: Object.freeze([Object.freeze({ kind: "shape" as const, scope: "project" as const })]),
    }),
  ]),
});

describe("query refresh in-flight scan vs handle disposal", () => {
  it("does not publish a disposed binding after an in-flight scan", async () => {
    const registry = createQueryRefreshBindingRegistry();
    const identity = recoveryIdentity({ sessionId: "stale-predecessor-race" });
    const predecessor = registry.mint(
      identity,
      {
        streamId: CURSOR_STREAM_ID,
        position: "0",
      },
      UNKNOWN_READS,
    );
    let releaseScan!: (read: ChangeRead) => void;
    let scanStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      scanStarted = resolve;
    });
    const recovery = createQueryRefreshRecovery({
      markAllDirty: () => undefined,
      lookup: (handle) => registry.lookup(handle),
      scanBinding(handle) {
        if (handle !== predecessor.handle) return Promise.resolve(undefined);
        return new Promise((resolve) => {
          scanStarted();
          releaseScan = (read) => resolve(registry.applyScan(handle, read));
        });
      },
    });
    const frames: unknown[] = [];
    recovery.subscribe(predecessor.handle, (event) => {
      frames.push(event);
      return true;
    });

    const recovering = recovery.recoverAttached();
    await started;
    const successor = registry.mint(
      { ...identity, generation: 2 },
      { streamId: CURSOR_STREAM_ID, position: "1" },
      UNKNOWN_READS,
    );
    registry.dispose(predecessor.handle);
    expect(registry.lookup(predecessor.handle)).toBeUndefined();
    releaseScan(FACT_READ);
    await recovering;

    expect(frames).toEqual([]);
    expect(JSON.stringify(frames)).not.toContain('"generation":1');
    expect(registry.lookup(successor.handle)?.identity.generation).toBe(2);
  });

  it("does not publish a disposed binding when the in-flight scan throws", async () => {
    const registry = createQueryRefreshBindingRegistry();
    const identity = recoveryIdentity({ sessionId: "stale-predecessor-error" });
    const predecessor = registry.mint(
      identity,
      {
        streamId: CURSOR_STREAM_ID,
        position: "0",
      },
      UNKNOWN_READS,
    );
    registry.applyScan(predecessor.handle, FACT_READ);
    let rejectScan!: (error: unknown) => void;
    let scanStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      scanStarted = resolve;
    });
    const recovery = createQueryRefreshRecovery({
      markAllDirty: () => undefined,
      lookup: (handle) => registry.lookup(handle),
      scanBinding(handle) {
        if (handle !== predecessor.handle) return Promise.resolve(undefined);
        return new Promise((_resolve, reject) => {
          scanStarted();
          rejectScan = reject;
        });
      },
    });
    const frames: unknown[] = [];
    recovery.subscribe(predecessor.handle, (event) => {
      frames.push(event);
      return true;
    });
    const recovering = recovery.recoverAttached();
    await started;
    registry.mint(
      { ...identity, generation: 2 },
      { streamId: CURSOR_STREAM_ID, position: "1" },
      UNKNOWN_READS,
    );
    registry.dispose(predecessor.handle);
    rejectScan(Object.freeze({ name: "QueryRefreshTransientScanFailure" }));
    await recovering;
    expect(frames).toEqual([]);
    expect(JSON.stringify(frames)).not.toContain('"generation":1');
  });
});

const EMPTY_READ: ChangeRead = Object.freeze({
  type: "incremental",
  head: { streamId: CURSOR_STREAM_ID, position: "1" },
  floor: { streamId: CURSOR_STREAM_ID, position: "0" },
  groups: Object.freeze([]),
});

/** The producer's scan step over scripted journal reads: a retained fence needs no read. */
function scriptedScan(
  registry: ReturnType<typeof createQueryRefreshBindingRegistry>,
  next: (handle: string) => Promise<ChangeRead>,
) {
  return async (handle: string) => {
    const before = registry.lookup(handle);
    if (before === undefined) return undefined;
    if (before.fenced === true) return { record: before, outcome: "fenced" as const };
    return registry.applyScan(handle, await next(handle));
  };
}

describe("query refresh fence and dirtiness across a discarded publish", () => {
  /** One recovery over a binding whose first scan waits for `releaseScan` and reads a shape fence. */
  async function fencingScanInFlight(sessionId: string) {
    const registry = createQueryRefreshBindingRegistry();
    const identity = recoveryIdentity({ sessionId });
    const binding = registry.mint(
      identity,
      { streamId: CURSOR_STREAM_ID, position: "0" },
      UNKNOWN_READS,
    );
    let releaseScan!: () => void;
    let scanStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      scanStarted = resolve;
    });
    let first = true;
    const disposedByFence: string[] = [];
    const recovery = createQueryRefreshRecovery({
      markAllDirty: () => undefined,
      lookup: (handle) => registry.lookup(handle),
      scanBinding: scriptedScan(registry, (handle) => {
        if (handle !== binding.handle || !first) return Promise.resolve(EMPTY_READ);
        first = false;
        return new Promise((resolve) => {
          scanStarted();
          releaseScan = () => resolve(SHAPE_FENCE_READ);
        });
      }),
      disposeFenced(handle) {
        disposedByFence.push(handle);
        registry.dispose(handle);
      },
    });
    const disconnected: unknown[] = [];
    const before = (event: unknown): boolean => {
      disconnected.push(event);
      return true;
    };
    recovery.subscribe(binding.handle, before);
    const recovering = recovery.recoverAttached();
    await started;
    recovery.unsubscribe(binding.handle, before);
    return {
      registry,
      identity,
      binding,
      recovery,
      recovering,
      disposedByFence,
      disconnected,
      releaseScan: () => {
        releaseScan();
      },
    };
  }

  it("a reconnect during a fencing scan closes and disposes the binding", async () => {
    const scan = await fencingScanInFlight("fence-across-reconnect");
    const reconnected: unknown[] = [];
    scan.recovery.subscribe(scan.binding.handle, (event) => {
      reconnected.push(event);
      return true;
    });
    scan.releaseScan();
    await scan.recovering;
    expect(scan.disconnected).toEqual([]);
    expect(reconnected).toEqual([{ type: "close", generation: scan.identity.generation }]);
    expect(scan.disposedByFence).toEqual([scan.binding.handle]);
    scan.recovery.dispose();
  });

  it("a fence scanned with no subscriber left stays on the record for the next one", async () => {
    const scan = await fencingScanInFlight("fence-without-subscriber");
    scan.releaseScan();
    await scan.recovering;
    expect(scan.disconnected).toEqual([]);
    expect(scan.registry.lookup(scan.binding.handle)?.fenced).toBe(true);
    const reconnected: unknown[] = [];
    scan.recovery.subscribe(scan.binding.handle, (event) => {
      reconnected.push(event);
      return true;
    });
    await scan.recovery.recoverAttached();
    expect(reconnected).toEqual([{ type: "close", generation: scan.identity.generation }]);
    expect(scan.disposedByFence).toEqual([scan.binding.handle]);
    scan.recovery.dispose();
  });

  it("a held binding keeps relevant dirtiness for its later subscriber", async () => {
    const registry = createQueryRefreshBindingRegistry();
    const identity = recoveryIdentity({ sessionId: "held-dirty-then-subscribe" });
    const binding = registry.mint(
      identity,
      { streamId: CURSOR_STREAM_ID, position: "0" },
      UNKNOWN_READS,
    );
    let read = FACT_READ;
    const recovery = createQueryRefreshRecovery(
      {
        markAllDirty: () => undefined,
        lookup: (handle) => registry.lookup(handle),
        scanBinding: scriptedScan(registry, () => Promise.resolve(read)),
      },
      0,
      10_000,
    );
    recovery.armPendingAttachment(binding.handle);
    recovery.retainPending(binding.handle);
    await recovery.recoverAttached();
    expect(registry.lookup(binding.handle)).toMatchObject({
      dirtyHead: { position: "1" },
      scanned: { position: "1" },
    });
    read = EMPTY_READ;
    const frames: unknown[] = [];
    recovery.subscribe(binding.handle, (event) => {
      frames.push(event);
      return true;
    });
    await recovery.recoverAttached();
    expect(frames).toEqual([{ type: "refresh", generation: identity.generation }]);
    recovery.dispose();
  });

  it("publishes nothing for a scan that inspected only unrelated groups", async () => {
    const registry = createQueryRefreshBindingRegistry();
    const identity = recoveryIdentity({ sessionId: "unrelated-scan" });
    const binding = registry.mint(
      identity,
      { streamId: CURSOR_STREAM_ID, position: "0" },
      Object.freeze({ kind: "tables", tables: new Set(["note"]) }),
    );
    const recovery = createQueryRefreshRecovery({
      markAllDirty: () => undefined,
      lookup: (handle) => registry.lookup(handle),
      scanBinding: scriptedScan(registry, () => Promise.resolve(FACT_READ)),
    });
    const frames: unknown[] = [];
    recovery.subscribe(binding.handle, (event) => {
      frames.push(event);
      return true;
    });
    await recovery.recoverAttached();
    expect(frames).toEqual([]);
    expect(registry.lookup(binding.handle)?.dirtyHead).toBeUndefined();
    recovery.dispose();
  });
});

/** An incremental read through `position`, with one task group there when `relevant`. */
function readThrough(position: string, relevant: boolean): ChangeRead {
  const cursor = { streamId: CURSOR_STREAM_ID, position };
  return Object.freeze({
    type: "incremental",
    head: cursor,
    floor: { streamId: CURSOR_STREAM_ID, position: "0" },
    groups: Object.freeze(
      relevant
        ? [
            Object.freeze({
              cursor,
              facts: Object.freeze([Object.freeze({ kind: "row" as const, table: "task" })]),
            }),
          ]
        : [],
    ),
  });
}

describe("query refresh repeat while a binding stays dirty", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("announces each newer change at once and repeats the same one only after a doubling delay", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const registry = createQueryRefreshBindingRegistry();
    const identity = recoveryIdentity({ sessionId: "repeat-while-dirty" });
    const binding = registry.mint(
      identity,
      { streamId: CURSOR_STREAM_ID, position: "0" },
      UNKNOWN_READS,
    );
    let read = readThrough("1", true);
    const recovery = createQueryRefreshRecovery(
      {
        markAllDirty: () => undefined,
        lookup: (handle) => registry.lookup(handle),
        scanBinding: scriptedScan(registry, () => Promise.resolve(read)),
      },
      0,
      0,
      100,
    );
    const frames: unknown[] = [];
    recovery.subscribe(binding.handle, (event) => {
      frames.push(event);
      return true;
    });
    const refreshes = async () => {
      await recovery.recoverAttached();
      return frames.length;
    };
    expect(await refreshes()).toBe(1);
    // Still dirty at position 1, as while a refetch is in flight: no repeat before the delay.
    read = readThrough("2", false);
    expect(await refreshes()).toBe(1);
    // A newer relevant change is announced without waiting.
    read = readThrough("3", true);
    expect(await refreshes()).toBe(2);
    read = readThrough("4", false);
    vi.advanceTimersByTime(99);
    expect(await refreshes()).toBe(2);
    vi.advanceTimersByTime(1);
    expect(await refreshes()).toBe(3);
    // The next repeat waits twice as long.
    vi.advanceTimersByTime(199);
    expect(await refreshes()).toBe(3);
    vi.advanceTimersByTime(1);
    expect(await refreshes()).toBe(4);
    expect(
      frames.every(
        (frame) =>
          JSON.stringify(frame) ===
          JSON.stringify({ type: "refresh", generation: identity.generation }),
      ),
    ).toBe(true);
    recovery.dispose();
  });

  it("counts the attach frame's refresh for dirtiness present at subscribe", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const registry = createQueryRefreshBindingRegistry();
    const identity = recoveryIdentity({ sessionId: "attach-dirty" });
    const binding = registry.mint(
      identity,
      { streamId: CURSOR_STREAM_ID, position: "0" },
      UNKNOWN_READS,
    );
    registry.applyScan(binding.handle, readThrough("1", true));
    const recovery = createQueryRefreshRecovery(
      {
        markAllDirty: () => undefined,
        lookup: (handle) => registry.lookup(handle),
        scanBinding: scriptedScan(registry, () => Promise.resolve(readThrough("2", false))),
      },
      0,
      0,
      100,
    );
    const frames: unknown[] = [];
    recovery.subscribe(binding.handle, (event) => {
      frames.push(event);
      return true;
    });
    await recovery.recoverAttached();
    expect(frames).toEqual([]);
    vi.advanceTimersByTime(100);
    await recovery.recoverAttached();
    expect(frames).toEqual([{ type: "refresh", generation: identity.generation }]);
    recovery.dispose();
  });

  it("keeps the retry time across a reattach to the same dirty position", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const registry = createQueryRefreshBindingRegistry();
    const identity = recoveryIdentity({ sessionId: "reattach-dirty" });
    const binding = registry.mint(
      identity,
      { streamId: CURSOR_STREAM_ID, position: "0" },
      UNKNOWN_READS,
    );
    let read = readThrough("1", true);
    const recovery = createQueryRefreshRecovery(
      {
        markAllDirty: () => undefined,
        lookup: (handle) => registry.lookup(handle),
        scanBinding: scriptedScan(registry, () => Promise.resolve(read)),
      },
      0,
      10_000,
      100,
    );
    const before: unknown[] = [];
    const first = (event: unknown): boolean => {
      before.push(event);
      return true;
    };
    recovery.subscribe(binding.handle, first);
    await recovery.recoverAttached();
    expect(before).toHaveLength(1);
    read = readThrough("2", false);
    // The client replaces its stream; the attach frame replays, and the client drops it.
    vi.advanceTimersByTime(60);
    recovery.unsubscribe(binding.handle, first);
    const after: unknown[] = [];
    recovery.subscribe(binding.handle, (event) => {
      after.push(event);
      return true;
    });
    vi.advanceTimersByTime(40);
    await recovery.recoverAttached();
    expect(after).toEqual([{ type: "refresh", generation: identity.generation }]);
    recovery.dispose();
  });
});

/** A stream of one binding: it records its frames and answers as a live or an ended stream does. */
function stream(accepts = true) {
  const frames: unknown[] = [];
  return {
    frames,
    publish(event: unknown): boolean {
      frames.push(event);
      return accepts;
    },
  };
}

/** One binding and its recovery, with the journal read of each scan set through `setRead`. */
function severalStreams(sessionId: string, disconnectGraceMs = 0, retryDelayMs = 0) {
  const registry = createQueryRefreshBindingRegistry();
  const identity = recoveryIdentity({ sessionId });
  const { handle } = registry.mint(
    identity,
    { streamId: CURSOR_STREAM_ID, position: "0" },
    UNKNOWN_READS,
  );
  let read: ChangeRead = EMPTY_READ;
  let scans = 0;
  const fenced: string[] = [];
  const expired: string[] = [];
  const scan = scriptedScan(registry, () => {
    scans += 1;
    return Promise.resolve(read);
  });
  const recovery = createQueryRefreshRecovery(
    {
      lookup: (candidate) => registry.lookup(candidate),
      scanBinding: scan,
      // As the producer does, with the last generation it issued.
      markAllDirty() {
        registry.markAllDirty(identity.generation);
      },
      // Records only: a binding still on the registry shows that the set, not disposal, stops scans.
      disposeFenced(candidate) {
        fenced.push(candidate);
      },
      disposeExpired(candidate) {
        expired.push(candidate);
        registry.dispose(candidate);
      },
    },
    0,
    disconnectGraceMs,
    retryDelayMs,
  );
  return {
    registry,
    handle,
    recovery,
    fenced,
    expired,
    refresh: { type: "refresh", generation: identity.generation },
    close: { type: "close", generation: identity.generation },
    generation: identity.generation,
    scan,
    scans: () => scans,
    setRead(next: ChangeRead) {
      read = next;
    },
  };
}

describe("query refresh with several streams on one binding", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("an older stream attaching late and then closing leaves the newer stream live", async () => {
    const binding = severalStreams("late-older-stream");
    const newer = stream();
    const older = stream();
    binding.recovery.subscribe(binding.handle, newer.publish);
    binding.recovery.subscribe(binding.handle, older.publish);
    binding.recovery.unsubscribe(binding.handle, older.publish);

    binding.setRead(readThrough("1", true));
    await binding.recovery.recoverAttached();
    expect(newer.frames).toEqual([binding.refresh]);
    expect(binding.scans()).toBe(1);

    binding.setRead(readThrough("2", true));
    await binding.recovery.recoverAttached();
    expect(newer.frames).toEqual([binding.refresh, binding.refresh]);
    expect(binding.scans()).toBe(2);
    expect(older.frames).toEqual([]);
    binding.recovery.dispose();
  });

  it("scans a binding once and sends each stream the frame", async () => {
    const binding = severalStreams("one-scan");
    const first = stream();
    const second = stream();
    binding.recovery.subscribe(binding.handle, first.publish);
    binding.recovery.subscribe(binding.handle, second.publish);
    binding.setRead(readThrough("1", true));
    await binding.recovery.recoverAttached();
    expect(binding.scans()).toBe(1);
    expect(first.frames).toEqual([binding.refresh]);
    expect(second.frames).toEqual([binding.refresh]);
    binding.recovery.dispose();
  });

  it("starts the disconnect lease only when the last stream leaves", () => {
    vi.useFakeTimers();
    const binding = severalStreams("last-stream-lease", 20);
    const first = stream();
    const second = stream();
    binding.recovery.subscribe(binding.handle, first.publish);
    binding.recovery.subscribe(binding.handle, second.publish);
    binding.recovery.unsubscribe(binding.handle, first.publish);
    vi.advanceTimersByTime(40);
    expect(binding.expired).toEqual([]);
    // Not a subscriber any more: it neither ends the binding nor starts a lease.
    binding.recovery.unsubscribe(binding.handle, first.publish);
    vi.advanceTimersByTime(40);
    expect(binding.expired).toEqual([]);
    binding.recovery.unsubscribe(binding.handle, second.publish);
    vi.advanceTimersByTime(19);
    expect(binding.expired).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(binding.expired).toEqual([binding.handle]);
    binding.recovery.dispose();
  });

  it("a shape fence reaches every stream and clears them, and their unsubscribes start no lease", async () => {
    vi.useFakeTimers();
    const binding = severalStreams("fence-every-stream", 20);
    // As query-wire does: a terminal frame unsubscribes its own stream as it is written.
    const endingStream = () => {
      const frames: unknown[] = [];
      const publish = (event: unknown): boolean => {
        frames.push(event);
        binding.recovery.unsubscribe(binding.handle, publish);
        return false;
      };
      return { frames, publish };
    };
    const first = endingStream();
    const second = endingStream();
    binding.recovery.subscribe(binding.handle, first.publish);
    binding.recovery.subscribe(binding.handle, second.publish);
    binding.setRead(SHAPE_FENCE_READ);
    await binding.recovery.recoverAttached();
    expect(first.frames).toEqual([binding.close]);
    expect(second.frames).toEqual([binding.close]);
    expect(binding.fenced).toEqual([binding.handle]);
    expect(binding.scans()).toBe(1);
    await binding.recovery.recoverAttached();
    expect(binding.scans()).toBe(1);
    vi.advanceTimersByTime(40);
    expect(binding.expired).toEqual([]);
    binding.recovery.dispose();
  });

  it("handOver carries a binding with one disconnect per stream, fences the rest with one close each, and forgets every binding it tracks", async () => {
    vi.useFakeTimers();
    const binding = severalStreams("hand-over", 20);
    const mint = () =>
      binding.registry.mint(
        recoveryIdentity({ sessionId: "hand-over" }),
        { streamId: CURSOR_STREAM_ID, position: "0" },
        UNKNOWN_READS,
      );
    const other = mint();
    const retained = mint();
    const pending = mint();
    const first = stream();
    const second = stream();
    const third = stream();
    binding.recovery.subscribe(binding.handle, first.publish);
    binding.recovery.subscribe(binding.handle, second.publish);
    binding.recovery.subscribe(other.handle, third.publish);
    binding.recovery.retainPending(retained.handle);
    binding.recovery.armPendingAttachment(pending.handle);
    // The image's scan says nothing: the decision is the caller's.
    binding.setRead(readThrough("1", false));

    const adopted: string[] = [];
    const carried = new Set([binding.handle, pending.handle]);
    binding.recovery.handOver(
      (record) => (carried.has(record.handle) ? undefined : "view"),
      (record) => {
        // Taken before its streams learn of it.
        if (record.handle === binding.handle) expect(first.frames).toEqual([]);
        adopted.push(record.handle);
      },
    );
    expect(adopted.sort()).toEqual([binding.handle, pending.handle].sort());
    const disconnect = { ...binding.close, type: "disconnect" };
    expect(first.frames).toEqual([disconnect]);
    expect(second.frames).toEqual([disconnect]);
    expect(third.frames).toEqual([{ type: "close", generation: other.identity.generation }]);
    expect([...binding.fenced].sort()).toEqual(
      [binding.handle, other.handle, retained.handle, pending.handle].sort(),
    );
    // Nothing is left to scan, expire or announce.
    await binding.recovery.recoverAttached();
    expect(binding.scans()).toBe(0);
    vi.advanceTimersByTime(40);
    expect(binding.expired).toEqual([]);
    expect(first.frames).toHaveLength(1);
    binding.recovery.dispose();
  });

  it("an unattached binding carried three times keeps its original lease deadline; an attached one starts its grace at the carry", () => {
    vi.useFakeTimers();
    const images = Array.from({ length: 4 }, (_, index) =>
      severalStreams(`carry-${index}`, 15_000),
    );
    const [first] = images;
    const attached = first!.registry.mint(
      recoveryIdentity({ sessionId: "carry-0" }),
      { streamId: CURSOR_STREAM_ID, position: "0" },
      UNKNOWN_READS,
    );
    const only = stream();
    first!.recovery.armPendingAttachment(first!.handle);
    first!.recovery.subscribe(attached.handle, only.publish);
    for (let index = 1; index < images.length; index += 1) {
      vi.advanceTimersByTime(3_000);
      const [from, to] = [images[index - 1]!, images[index]!];
      from.recovery.handOver(
        () => undefined,
        (record, carried) => {
          to.registry.adopt(record, `image-${index}` as never);
          return to.recovery.receive(record.handle, carried);
        },
      );
    }
    const last = images.at(-1)!;
    // Carried at 3, 6 and 9 s; minted at 0 s with a 15 s grace.
    vi.advanceTimersByTime(5_999);
    expect(last.expired).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(last.expired).toEqual([first!.handle]);
    // The attached one's stream ended at the first carry (3 s): its grace runs from then.
    vi.advanceTimersByTime(2_999);
    expect(last.expired).toEqual([first!.handle]);
    vi.advanceTimersByTime(1);
    expect(last.expired).toEqual([first!.handle, attached.handle]);
    for (const image of images) image.recovery.dispose();
  });

  it("a carried hold stays held on the successor until the original retain releases it", () => {
    vi.useFakeTimers();
    const [from, to] = [severalStreams("hold-from", 20), severalStreams("hold-to", 20)];
    const release = from.recovery.retainPending(from.handle);
    from.recovery.handOver(
      () => undefined,
      (record, carried) => {
        to.registry.adopt(record, "image-to" as never);
        return to.recovery.receive(record.handle, carried);
      },
    );
    vi.advanceTimersByTime(1_000);
    expect(to.expired).toEqual([]);
    release();
    vi.advanceTimersByTime(19);
    expect(to.expired).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(to.expired).toEqual([from.handle]);
    // Released once: a second call does nothing.
    release();
    from.recovery.dispose();
    to.recovery.dispose();
  });

  it("markAllDirty sends every attached binding one refresh, disposes nothing, and leaves a hand-over as it was", async () => {
    vi.useFakeTimers();
    const binding = severalStreams("mark-all-dirty", 20, 60_000);
    const start = { streamId: CURSOR_STREAM_ID, position: "0" };
    const mint = () =>
      binding.registry.mint(
        recoveryIdentity({ sessionId: "mark-all-dirty" }),
        start,
        UNKNOWN_READS,
      );
    const other = mint();
    const retained = mint();
    const pending = mint();
    const first = stream();
    const second = stream();
    const third = stream();
    binding.recovery.subscribe(binding.handle, first.publish);
    binding.recovery.subscribe(binding.handle, second.publish);
    binding.recovery.subscribe(other.handle, third.publish);
    binding.recovery.retainPending(retained.handle);
    binding.recovery.armPendingAttachment(pending.handle);
    const otherRefresh = { type: "refresh", generation: other.identity.generation };

    binding.recovery.markAllDirty();
    expect(first.frames).toEqual([binding.refresh]);
    expect(second.frames).toEqual([binding.refresh]);
    expect(third.frames).toEqual([otherRefresh]);
    // The mark is the caller's: no journal read, and no binding ends.
    expect(binding.scans()).toBe(0);
    expect(binding.fenced).toEqual([]);
    for (const handle of [binding.handle, other.handle, retained.handle, pending.handle])
      expect(binding.registry.lookup(handle)?.dirtyHead).toEqual(start);

    // A binding awaiting attachment: the scan its attachment runs answers `refresh` with nothing
    // in the journal.
    binding.setRead(readThrough("1", false));
    expect((await binding.scan(pending.handle))?.outcome).toBe("refresh");

    // The same mark again is no news inside the retry delay; a later relevant change still is.
    binding.recovery.markAllDirty();
    await binding.recovery.recoverAttached();
    expect(first.frames).toEqual([binding.refresh]);
    expect(third.frames).toEqual([otherRefresh]);
    binding.setRead(readThrough("2", true));
    await binding.recovery.recoverAttached();
    expect(first.frames).toEqual([binding.refresh, binding.refresh]);
    expect(third.frames).toEqual([otherRefresh, otherRefresh]);

    // The pending binding's lease kept running.
    vi.advanceTimersByTime(20);
    expect(binding.expired).toEqual([pending.handle]);

    binding.recovery.handOver(
      () => "view",
      () => {},
    );
    expect(first.frames.at(-1)).toEqual(binding.close);
    expect(second.frames.at(-1)).toEqual(binding.close);
    expect(third.frames.at(-1)).toEqual({ type: "close", generation: other.identity.generation });
    expect([...binding.fenced].sort()).toEqual(
      [binding.handle, other.handle, retained.handle].sort(),
    );
    binding.recovery.dispose();
  });

  it("markAllDirty leaves a fenced binding to its close", async () => {
    const binding = severalStreams("mark-all-dirty-fenced");
    const only = stream();
    binding.recovery.subscribe(binding.handle, only.publish);
    // A scan outside the recovery (another stream's admission) fenced the record.
    binding.setRead(SHAPE_FENCE_READ);
    expect((await binding.scan(binding.handle))?.outcome).toBe("fenced");

    binding.recovery.markAllDirty();
    expect(only.frames).toEqual([]);
    expect(binding.registry.lookup(binding.handle)?.dirtyHead).toBeUndefined();
    await binding.recovery.recoverAttached();
    expect(only.frames).toEqual([binding.close]);
    binding.recovery.dispose();
  });

  it("a terminal frame reaches every stream and clears them, and their unsubscribes start no lease", async () => {
    vi.useFakeTimers();
    const binding = severalStreams("terminal-every-stream", 20);
    const frames: Record<string, unknown[]> = { first: [], second: [] };
    const ending = (name: string) => {
      const publish = (event: unknown): boolean => {
        frames[name]!.push(event);
        binding.recovery.unsubscribe(binding.handle, publish);
        return false;
      };
      return publish;
    };
    binding.recovery.subscribe(binding.handle, ending("first"));
    binding.recovery.subscribe(binding.handle, ending("second"));
    const terminal = queryTransportFailure(binding.generation);
    binding.recovery.publishTerminal(binding.handle, terminal);
    expect(frames).toEqual({ first: [terminal], second: [terminal] });
    await binding.recovery.recoverAttached();
    expect(binding.scans()).toBe(0);
    vi.advanceTimersByTime(40);
    expect(binding.expired).toEqual([]);
    binding.recovery.dispose();
  });

  it.each([
    ["before", [false, true]],
    ["after", [true, false]],
  ] as const)(
    "a stream refusing %s the live one neither blocks delivery nor the retry timing",
    async (_name, order) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const binding = severalStreams(`refusal-${String(order[0])}`, 0, 100);
      const streams = order.map((accepts) => stream(accepts));
      const live = streams[order.indexOf(true)]!;
      for (const each of streams) binding.recovery.subscribe(binding.handle, each.publish);
      binding.setRead(readThrough("1", true));
      await binding.recovery.recoverAttached();
      expect(live.frames).toEqual([binding.refresh]);
      // Announced, because the live stream accepted it: no repeat before the delay.
      binding.setRead(readThrough("2", false));
      await binding.recovery.recoverAttached();
      expect(live.frames).toHaveLength(1);
      vi.advanceTimersByTime(100);
      await binding.recovery.recoverAttached();
      expect(live.frames).toHaveLength(2);
      binding.recovery.dispose();
    },
  );

  it("a position every stream refused is not announced, and a later attach announces it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const binding = severalStreams("all-refused", 0, 100);
    const ended = stream(false);
    binding.recovery.subscribe(binding.handle, ended.publish);
    binding.setRead(readThrough("1", true));
    await binding.recovery.recoverAttached();
    binding.setRead(readThrough("2", false));
    await binding.recovery.recoverAttached();
    // Retried without waiting: nothing accepted it.
    expect(ended.frames).toHaveLength(2);
    const live = stream();
    binding.recovery.subscribe(binding.handle, live.publish);
    await binding.recovery.recoverAttached();
    // Its attach frame carried the position, so the retry delay now runs.
    expect(live.frames).toEqual([]);
    vi.advanceTimersByTime(100);
    await binding.recovery.recoverAttached();
    expect(live.frames).toEqual([binding.refresh]);
    binding.recovery.dispose();
  });

  it("a position only a late older stream's attach frame carried still reaches the newer stream at once", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const binding = severalStreams("attach-frame-to-dead-stream", 0, 100);
    const newer = stream();
    binding.recovery.subscribe(binding.handle, newer.publish);
    // The older stream's own admission scan finds the change. Its attach frame goes to an aborted
    // stream, whose frames the client ignores.
    binding.registry.applyScan(binding.handle, readThrough("1", true));
    const older = stream();
    binding.recovery.subscribe(binding.handle, older.publish);
    expect(newer.frames).toEqual([binding.refresh]);
    expect(older.frames).toEqual([]);
    binding.recovery.unsubscribe(binding.handle, older.publish);
    // One announcement: the next scan does not repeat it to the newer stream before the delay.
    binding.setRead(readThrough("2", false));
    await binding.recovery.recoverAttached();
    expect(newer.frames).toHaveLength(1);
    vi.advanceTimersByTime(100);
    await binding.recovery.recoverAttached();
    expect(newer.frames).toHaveLength(2);
    binding.recovery.dispose();
  });

  it("a newer stream attaching to an announced position sends the others nothing and keeps the retry time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const binding = severalStreams("attach-after-announcement", 0, 100);
    const older = stream();
    binding.recovery.subscribe(binding.handle, older.publish);
    binding.setRead(readThrough("1", true));
    await binding.recovery.recoverAttached();
    expect(older.frames).toHaveLength(1);
    binding.setRead(readThrough("2", false));
    vi.advanceTimersByTime(60);
    const newer = stream();
    binding.recovery.subscribe(binding.handle, newer.publish);
    expect(older.frames).toHaveLength(1);
    vi.advanceTimersByTime(39);
    await binding.recovery.recoverAttached();
    expect(newer.frames).toEqual([]);
    vi.advanceTimersByTime(1);
    await binding.recovery.recoverAttached();
    expect(newer.frames).toEqual([binding.refresh]);
    expect(older.frames).toHaveLength(2);
    binding.recovery.dispose();
  });
});

describe("query refresh disconnect grace versus in-flight scan", () => {
  it("does not publish a stale generation when the scan resolves after expiry", async () => {
    const registry = createQueryRefreshBindingRegistry();
    const identity = recoveryIdentity({ sessionId: "expiry-resolved" });
    const binding = registry.mint(
      identity,
      {
        streamId: CURSOR_STREAM_ID,
        position: "0",
      },
      UNKNOWN_READS,
    );
    let releaseScan!: (read: ChangeRead) => void;
    let scanStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      scanStarted = resolve;
    });
    const recovery = createQueryRefreshRecovery(
      {
        markAllDirty: () => undefined,
        lookup: (handle) => registry.lookup(handle),
        scanBinding(handle) {
          if (handle !== binding.handle) return Promise.resolve(undefined);
          return new Promise((resolve) => {
            scanStarted();
            releaseScan = (read) => resolve(registry.applyScan(handle, read));
          });
        },
        disposeExpired(handle) {
          registry.dispose(handle);
        },
      },
      0,
      25,
    );
    const frames: unknown[] = [];
    const publish = (event: unknown): boolean => {
      frames.push(event);
      return true;
    };
    recovery.subscribe(binding.handle, publish);
    const recovering = recovery.recoverAttached();
    await started;
    recovery.unsubscribe(binding.handle, publish);
    await waitUntil(() => registry.lookup(binding.handle) === undefined);
    releaseScan(FACT_READ);
    await recovering;
    expect(frames).toEqual([]);
    expect(JSON.stringify(frames)).not.toContain('"generation":1');
    expect(registry.lookup(binding.handle)).toBeUndefined();
    recovery.dispose();
  });

  it("does not publish a stale generation when the scan rejects after expiry", async () => {
    const registry = createQueryRefreshBindingRegistry();
    const identity = recoveryIdentity({ sessionId: "expiry-rejected" });
    const binding = registry.mint(
      identity,
      {
        streamId: CURSOR_STREAM_ID,
        position: "0",
      },
      UNKNOWN_READS,
    );
    registry.applyScan(binding.handle, FACT_READ);
    let rejectScan!: (error: unknown) => void;
    let scanStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      scanStarted = resolve;
    });
    const recovery = createQueryRefreshRecovery(
      {
        markAllDirty: () => undefined,
        lookup: (handle) => registry.lookup(handle),
        scanBinding(handle) {
          if (handle !== binding.handle) return Promise.resolve(undefined);
          return new Promise((_resolve, reject) => {
            scanStarted();
            rejectScan = reject;
          });
        },
        disposeExpired(handle) {
          registry.dispose(handle);
        },
      },
      0,
      25,
    );
    const frames: unknown[] = [];
    const publish = (event: unknown): boolean => {
      frames.push(event);
      return true;
    };
    recovery.subscribe(binding.handle, publish);
    const recovering = recovery.recoverAttached();
    await started;
    recovery.unsubscribe(binding.handle, publish);
    await waitUntil(() => registry.lookup(binding.handle) === undefined);
    rejectScan(Object.freeze({ name: "QueryRefreshTransientScanFailure" }));
    await recovering;
    expect(frames).toEqual([]);
    expect(JSON.stringify(frames)).not.toContain('"generation":1');
    expect(registry.lookup(binding.handle)).toBeUndefined();
    recovery.dispose();
  });
});

describe("query refresh pending ownership", () => {
  // Leases are plain timeouts: fake time drives the 20 ms disconnect grace.
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("a retained binding survives past the normal disconnect grace", async () => {
    const registry = createQueryRefreshBindingRegistry();
    const identity = recoveryIdentity({ sessionId: "held-survives-grace" });
    const binding = registry.mint(
      identity,
      { streamId: CURSOR_STREAM_ID, position: "0" },
      UNKNOWN_READS,
    );
    const recovery = createQueryRefreshRecovery(
      {
        markAllDirty: () => undefined,
        lookup: (handle) => registry.lookup(handle),
        scanBinding: () => Promise.resolve(undefined),
        disposeExpired(handle) {
          registry.dispose(handle);
        },
      },
      0,
      20,
    );
    recovery.armPendingAttachment(binding.handle);
    recovery.retainPending(binding.handle);
    vi.advanceTimersByTime(80);
    expect(registry.lookup(binding.handle)).toBeDefined();
    recovery.dispose();
  });

  it("releasing a retained binding restarts the normal disconnect grace", async () => {
    const registry = createQueryRefreshBindingRegistry();
    const identity = recoveryIdentity({ sessionId: "held-release-restarts-grace" });
    const binding = registry.mint(
      identity,
      { streamId: CURSOR_STREAM_ID, position: "0" },
      UNKNOWN_READS,
    );
    const recovery = createQueryRefreshRecovery(
      {
        markAllDirty: () => undefined,
        lookup: (handle) => registry.lookup(handle),
        scanBinding: () => Promise.resolve(undefined),
        disposeExpired(handle) {
          registry.dispose(handle);
        },
      },
      0,
      20,
    );
    recovery.armPendingAttachment(binding.handle);
    const release = recovery.retainPending(binding.handle);
    vi.advanceTimersByTime(40);
    expect(registry.lookup(binding.handle)).toBeDefined();
    release();
    vi.advanceTimersByTime(20);
    expect(registry.lookup(binding.handle)).toBeUndefined();
    recovery.dispose();
  });

  it("subscribing before release leaves the binding attached, not expired", async () => {
    const registry = createQueryRefreshBindingRegistry();
    const identity = recoveryIdentity({ sessionId: "held-subscribe-then-release" });
    const binding = registry.mint(
      identity,
      { streamId: CURSOR_STREAM_ID, position: "0" },
      UNKNOWN_READS,
    );
    const recovery = createQueryRefreshRecovery(
      {
        markAllDirty: () => undefined,
        lookup: (handle) => registry.lookup(handle),
        scanBinding: () => Promise.resolve(undefined),
        disposeExpired(handle) {
          registry.dispose(handle);
        },
      },
      0,
      20,
    );
    recovery.armPendingAttachment(binding.handle);
    const release = recovery.retainPending(binding.handle);
    const frames: unknown[] = [];
    recovery.subscribe(binding.handle, (event) => {
      frames.push(event);
      return true;
    });
    release();
    vi.advanceTimersByTime(40);
    expect(registry.lookup(binding.handle)).toBeDefined();
    expect(frames).toEqual([]);
    recovery.dispose();
  });

  it("a committed shape fence disposes a retained binding immediately, not at the grace deadline", async () => {
    const registry = createQueryRefreshBindingRegistry();
    const identity = recoveryIdentity({ sessionId: "held-shape-fence" });
    const binding = registry.mint(
      identity,
      { streamId: CURSOR_STREAM_ID, position: "0" },
      UNKNOWN_READS,
    );
    const disposedByFence: string[] = [];
    const recovery = createQueryRefreshRecovery(
      {
        markAllDirty: () => undefined,
        lookup: (handle) => registry.lookup(handle),
        scanBinding: (handle) =>
          Promise.resolve(
            handle === binding.handle ? registry.applyScan(handle, SHAPE_FENCE_READ) : undefined,
          ),
        disposeFenced(handle) {
          disposedByFence.push(handle);
          registry.dispose(handle);
        },
      },
      0,
      10_000,
    ); // grace far longer than the test; only the fence explains disposal
    recovery.armPendingAttachment(binding.handle);
    recovery.retainPending(binding.handle);
    await recovery.recoverAttached();
    expect(disposedByFence).toEqual([binding.handle]);
    expect(registry.lookup(binding.handle)).toBeUndefined();
    recovery.dispose();
  });

  it("retaining one binding does not affect another pending binding's grace", async () => {
    const registry = createQueryRefreshBindingRegistry();
    const heldBinding = registry.mint(
      recoveryIdentity({ sessionId: "held-other-a" }),
      { streamId: CURSOR_STREAM_ID, position: "0" },
      UNKNOWN_READS,
    );
    const plainBinding = registry.mint(
      recoveryIdentity({ sessionId: "held-other-b" }),
      { streamId: CURSOR_STREAM_ID, position: "0" },
      UNKNOWN_READS,
    );
    const recovery = createQueryRefreshRecovery(
      {
        markAllDirty: () => undefined,
        lookup: (handle) => registry.lookup(handle),
        scanBinding: () => Promise.resolve(undefined),
        disposeExpired(handle) {
          registry.dispose(handle);
        },
      },
      0,
      20,
    );
    recovery.armPendingAttachment(heldBinding.handle);
    recovery.retainPending(heldBinding.handle);
    recovery.armPendingAttachment(plainBinding.handle);
    vi.advanceTimersByTime(20);
    expect(registry.lookup(plainBinding.handle)).toBeUndefined();
    expect(registry.lookup(heldBinding.handle)).toBeDefined();
    recovery.dispose();
  });

  it("release is idempotent", async () => {
    const registry = createQueryRefreshBindingRegistry();
    const identity = recoveryIdentity({ sessionId: "held-idempotent-release" });
    const binding = registry.mint(
      identity,
      { streamId: CURSOR_STREAM_ID, position: "0" },
      UNKNOWN_READS,
    );
    const recovery = createQueryRefreshRecovery(
      {
        markAllDirty: () => undefined,
        lookup: (handle) => registry.lookup(handle),
        scanBinding: () => Promise.resolve(undefined),
        disposeExpired(handle) {
          registry.dispose(handle);
        },
      },
      0,
      20,
    );
    recovery.armPendingAttachment(binding.handle);
    const release = recovery.retainPending(binding.handle);
    expect(() => {
      release();
      release();
    }).not.toThrow();
    vi.advanceTimersByTime(20);
    expect(registry.lookup(binding.handle)).toBeUndefined();
    recovery.dispose();
  });

  it("a stale release cannot clear a LATER retain's hold on the same handle (single-owner tokens)", async () => {
    const registry = createQueryRefreshBindingRegistry();
    const identity = recoveryIdentity({ sessionId: "held-stale-release-vs-later-retain" });
    const binding = registry.mint(
      identity,
      { streamId: CURSOR_STREAM_ID, position: "0" },
      UNKNOWN_READS,
    );
    const recovery = createQueryRefreshRecovery(
      {
        markAllDirty: () => undefined,
        lookup: (handle) => registry.lookup(handle),
        scanBinding: () => Promise.resolve(undefined),
        disposeExpired(handle) {
          registry.dispose(handle);
        },
      },
      0,
      20,
    );
    recovery.armPendingAttachment(binding.handle);
    const r1 = recovery.retainPending(binding.handle);
    r1(); // releases r1's own hold
    const r2 = recovery.retainPending(binding.handle); // a fresh, independent hold
    r1(); // stale — must be a no-op, must NOT clear r2's hold or restart a lease under it
    vi.advanceTimersByTime(60); // well past the 20ms grace
    expect(registry.lookup(binding.handle)).toBeDefined();
    r2();
    vi.advanceTimersByTime(20);
    expect(registry.lookup(binding.handle)).toBeUndefined();
    recovery.dispose();
  });

  it("disconnect while held: subscribe/unsubscribe survives the grace; resubscribing then releasing arms no lease", async () => {
    const registry = createQueryRefreshBindingRegistry();
    const identity = recoveryIdentity({ sessionId: "held-disconnect-cycle" });
    const binding = registry.mint(
      identity,
      { streamId: CURSOR_STREAM_ID, position: "0" },
      UNKNOWN_READS,
    );
    const recovery = createQueryRefreshRecovery(
      {
        markAllDirty: () => undefined,
        lookup: (handle) => registry.lookup(handle),
        scanBinding: () => Promise.resolve(undefined),
        disposeExpired(handle) {
          registry.dispose(handle);
        },
      },
      0,
      20,
    );
    recovery.armPendingAttachment(binding.handle);
    const release = recovery.retainPending(binding.handle);
    const publish1 = (): boolean => true;
    recovery.subscribe(binding.handle, publish1);
    recovery.unsubscribe(binding.handle, publish1);
    vi.advanceTimersByTime(40); // past the grace — still held, must survive
    expect(registry.lookup(binding.handle)).toBeDefined();
    const publish2 = (): boolean => true;
    recovery.subscribe(binding.handle, publish2);
    release(); // now subscribed — must arm no lease
    vi.advanceTimersByTime(40); // long enough for a stray lease to expire
    expect(registry.lookup(binding.handle)).toBeDefined();
    recovery.dispose();
  });

  it("retire clears the hold, so the same handle can be retained again", async () => {
    const registry = createQueryRefreshBindingRegistry();
    const identity = recoveryIdentity({ sessionId: "held-retire-clears-hold" });
    const binding = registry.mint(
      identity,
      { streamId: CURSOR_STREAM_ID, position: "0" },
      UNKNOWN_READS,
    );
    const recovery = createQueryRefreshRecovery(
      {
        markAllDirty: () => undefined,
        lookup: (handle) => registry.lookup(handle),
        scanBinding: () => Promise.resolve(undefined),
      },
      0,
      20,
    );
    recovery.armPendingAttachment(binding.handle);
    const stale = recovery.retainPending(binding.handle);
    recovery.retire(binding.handle); // e.g. the host disposing the binding through another path
    expect(() => recovery.retainPending(binding.handle)).not.toThrow();
    // The stale first release must still be a harmless no-op afterward.
    expect(() => stale()).not.toThrow();
    recovery.dispose();
  });

  it("a shape fence disposes a handle that is both held and subscribed, and clears the hold", async () => {
    const registry = createQueryRefreshBindingRegistry();
    const identity = recoveryIdentity({ sessionId: "held-and-subscribed-shape-fence" });
    const binding = registry.mint(
      identity,
      { streamId: CURSOR_STREAM_ID, position: "0" },
      UNKNOWN_READS,
    );
    const disposedByFence: string[] = [];
    const closes: unknown[] = [];
    const recovery = createQueryRefreshRecovery(
      {
        markAllDirty: () => undefined,
        lookup: (handle) => registry.lookup(handle),
        scanBinding: (handle) =>
          Promise.resolve(
            handle === binding.handle ? registry.applyScan(handle, SHAPE_FENCE_READ) : undefined,
          ),
        // Deliberately does NOT call `recovery.retire` — proves the module clears the hold itself
        // rather than depending on production wiring to do it.
        disposeFenced(handle) {
          disposedByFence.push(handle);
          registry.dispose(handle);
        },
      },
      0,
      10_000,
    );
    recovery.armPendingAttachment(binding.handle);
    recovery.retainPending(binding.handle);
    recovery.subscribe(binding.handle, (event) => {
      closes.push(event);
      return true;
    });
    await recovery.recoverAttached();
    expect(disposedByFence).toEqual([binding.handle]);
    expect(registry.lookup(binding.handle)).toBeUndefined();
    expect(closes).toEqual([{ type: "close", generation: identity.generation }]);
    // No stray hold remains: retaining the same handle string again does not throw "already retained".
    expect(() => recovery.retainPending(binding.handle)).not.toThrow();
    recovery.dispose();
  });

  it("retaining an already-held handle throws (single owner)", async () => {
    const registry = createQueryRefreshBindingRegistry();
    const identity = recoveryIdentity({ sessionId: "held-double-retain-throws" });
    const binding = registry.mint(
      identity,
      { streamId: CURSOR_STREAM_ID, position: "0" },
      UNKNOWN_READS,
    );
    const recovery = createQueryRefreshRecovery(
      {
        markAllDirty: () => undefined,
        lookup: (handle) => registry.lookup(handle),
        scanBinding: () => Promise.resolve(undefined),
      },
      0,
      20,
    );
    recovery.armPendingAttachment(binding.handle);
    recovery.retainPending(binding.handle);
    expect(() => recovery.retainPending(binding.handle)).toThrow();
    recovery.dispose();
  });

  it("retainPending after dispose() is a harmless no-op", async () => {
    const registry = createQueryRefreshBindingRegistry();
    const identity = recoveryIdentity({ sessionId: "held-after-dispose" });
    const binding = registry.mint(
      identity,
      { streamId: CURSOR_STREAM_ID, position: "0" },
      UNKNOWN_READS,
    );
    const recovery = createQueryRefreshRecovery(
      {
        markAllDirty: () => undefined,
        lookup: (handle) => registry.lookup(handle),
        scanBinding: () => Promise.resolve(undefined),
      },
      0,
      20,
    );
    recovery.dispose();
    let release!: () => void;
    expect(() => {
      release = recovery.retainPending(binding.handle);
    }).not.toThrow();
    expect(() => release()).not.toThrow();
  });
});

describe("query refresh markAllDirty over an image's assembly", () => {
  it("mints dirty a binding whose read began before the mark, and clean one whose read began after", async () => {
    const harness = await openPersistentPgliteRecovery();
    harnesses.push(harness);
    dataDirs.add(harness.dataDir!);
    const { producer, recovery } = harness.assembly;
    const packet = await authorizedSelect(harness.binding);
    /** A read: it took `generation` when it began, and mints when its snapshot answers. */
    const read = (sessionId: string, generation: number) =>
      producer.produce({
        identity: recoveryIdentity({ sessionId, generation }),
        callableId: TASK_QUERY,
        packet,
      });

    const attached = await read("minted-before", producer.nextGeneration());
    const frames: unknown[] = [];
    recovery.subscribe(attached.binding.handle, (event) => {
      frames.push(event);
      return true;
    });
    // This read has begun and holds no binding yet when the mark lands.
    const inFlight = producer.nextGeneration();

    recovery.markAllDirty();
    expect(frames).toEqual([{ type: "refresh", generation: attached.binding.identity.generation }]);
    expect(producer.lookup(attached.binding.handle)?.dirtyHead).toEqual(attached.head);

    const late = await read("began-before", inFlight);
    expect(producer.lookup(late.binding.handle)?.dirtyHead).toEqual(late.head);
    expect((await producer.scanBinding(late.binding.handle))?.outcome).toBe("refresh");

    const fresh = await read("began-after", producer.nextGeneration());
    expect(producer.lookup(fresh.binding.handle)?.dirtyHead).toBeUndefined();
    expect((await producer.scanBinding(fresh.binding.handle))?.outcome).toBe("current");
  });
});

// PostgreSQL recovery journeys are owned by query-refresh-recovery.live.test.ts.
describe("query refresh recovery across persistent PGlite restart", () => {
  it("reopens a persistent PGlite database after a missed wake and converges", async () => {
    const first = await openPersistentPgliteRecovery();
    harnesses.push(first);
    dataDirs.add(first.dataDir!);
    const packet = await authorizedSelect(first.binding);
    const produced = await first.assembly.producer.produce({
      identity: recoveryIdentity({ sessionId: "restart" }),
      callableId: TASK_QUERY,
      packet,
    });
    const handle = produced.binding.handle;
    first.assembly.recovery.fault.crashBeforeWake = true;
    await commitTaskWrite(first, "reopened");
    const dataDir = first.dataDir!;
    await first.close();
    harnesses.splice(harnesses.indexOf(first), 1);

    const reopened = await reopenPersistentPgliteRecovery(dataDir);
    harnesses.push(reopened);
    expect(reopened.assembly.producer.lookup(handle)).toBeUndefined();
    const restored = await reopened.assembly.producer.produce({
      identity: recoveryIdentity({ sessionId: "restart-2" }),
      callableId: TASK_QUERY,
      packet: await authorizedSelect(reopened.binding),
    });
    expect(restored.value).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: TASK_ID_TWO, title: "reopened" })]),
    );
  });
});
