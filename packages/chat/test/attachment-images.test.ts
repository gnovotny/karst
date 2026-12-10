// The transcript reads a user message's images one at a time through the conversation's route,
// asks a 404 once more after a second (Pi emits before it appends), and forgets a failed read so
// a later mount asks again. A queued read nobody waits for is skipped, and a stuck one times out.
import { describe, expect, test, vi } from "vitest";

import {
  createImageReader,
  IMAGE_NOT_FOUND_RETRY_MS,
  IMAGE_READ_TIMEOUT_MS,
} from "../src/attachment-images";
import type { ConversationAttachmentRead, ConversationAttachmentTarget } from "../src/binding";

const blob = new Blob([new Uint8Array([0x89, 0x50])], { type: "image/png" });
const found: ConversationAttachmentRead = { ok: true, blob };
const missing: ConversationAttachmentRead = { ok: false, notFound: true, message: "HTTP 404" };
const broken: ConversationAttachmentRead = { ok: false, notFound: false, message: "HTTP 500" };

describe("image reads", () => {
  test("go one at a time, in the order asked, and a read blob is kept", async () => {
    const log: string[] = [];
    const pending: (() => void)[] = [];
    const reader = createImageReader(
      (target: ConversationAttachmentTarget) =>
        new Promise((resolve) => {
          log.push(`start ${JSON.stringify(target)}`);
          pending.push(() => resolve(found));
        }),
    );
    const first = reader.image(5, 1);
    const second = reader.image(5, 2);
    await Promise.resolve();
    await Promise.resolve();
    expect(log).toEqual(['start {"kind":"image","timestamp":5,"index":1}']);
    pending.shift()!();
    expect(await first).toBe(blob);
    await settledReads();
    expect(log).toHaveLength(2);
    pending.shift()!();
    expect(await second).toBe(blob);
    // Asked again (the window mounted the row again): no request.
    expect(await reader.image(5, 1)).toBe(blob);
    expect(log).toHaveLength(2);
  });

  test("a 404 is asked once more after a second; a second 404 or another failure leaves the placeholder", async () => {
    const waits: number[] = [];
    const answers = [missing, found, missing, missing, broken, found];
    const asked: string[] = [];
    const reader = createImageReader(
      async (target) => {
        asked.push(`${String((target as { index: number }).index)}`);
        return answers.shift()!;
      },
      async (ms) => {
        waits.push(ms);
      },
    );
    expect(await reader.image(1, 1)).toBe(blob);
    expect(await reader.image(1, 2)).toBeNull();
    expect(await reader.image(1, 3)).toBeNull();
    expect(waits).toEqual([IMAGE_NOT_FOUND_RETRY_MS, IMAGE_NOT_FOUND_RETRY_MS]);
    expect(asked).toEqual(["1", "1", "2", "2", "3"]);
    // A failed read is forgotten: asking again reads again.
    expect(await reader.image(1, 3)).toBe(blob);
  });

  test("a queued read whose callers left, or after dispose, asks nothing; one still wanted reads", async () => {
    const asked: number[] = [];
    let release!: () => void;
    const reader = createImageReader(async (target) => {
      const index = (target as { index: number }).index;
      asked.push(index);
      if (index === 1) await new Promise<void>((resolve) => (release = resolve));
      return found;
    });
    const first = reader.image(7, 1);
    const left = new AbortController();
    const gone = reader.image(7, 2, left.signal);
    // Two callers of one image: one leaving keeps the read.
    const stays = new AbortController();
    const shared = reader.image(7, 3, stays.signal);
    const sharedLeft = new AbortController();
    void reader.image(7, 3, sharedLeft.signal);
    left.abort();
    sharedLeft.abort();
    await settledReads();
    release();
    expect(await first).toBe(blob);
    expect(await gone).toBeNull();
    expect(await shared).toBe(blob);
    expect(asked).toEqual([1, 3]);
    // A row mounted again asks again.
    expect(await reader.image(7, 2)).toBe(blob);
    expect(asked).toEqual([1, 3, 2]);

    // Disposed: the running read is aborted and the queued one skipped.
    let aborted: AbortSignal | undefined;
    const stuck = createImageReader(
      (_target, signal) =>
        new Promise(() => {
          aborted = signal;
        }),
    );
    const running = stuck.image(8, 1);
    const queued = stuck.image(8, 2);
    await settledReads();
    stuck.dispose();
    expect(aborted?.aborted).toBe(true);
    expect(await running).toBeNull();
    expect(await queued).toBeNull();
    expect(await stuck.image(8, 3)).toBeNull();
  });

  test("a read that never answers is aborted after the timeout and the queue moves on", async () => {
    vi.useFakeTimers();
    try {
      const signals: AbortSignal[] = [];
      const reader = createImageReader((target, signal) => {
        signals.push(signal);
        return (target as { index: number }).index === 1
          ? new Promise(() => {})
          : Promise.resolve(found);
      });
      const hung = reader.image(9, 1);
      const next = reader.image(9, 2);
      await vi.advanceTimersByTimeAsync(IMAGE_READ_TIMEOUT_MS - 1);
      expect(signals).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(signals[0]!.aborted).toBe(true);
      expect(await hung).toBeNull();
      expect(await next).toBe(blob);
    } finally {
      vi.useRealTimers();
    }
  });
});

/** Lets queued promise callbacks run. */
const settledReads = () => new Promise((resolve) => setTimeout(resolve, 0));
