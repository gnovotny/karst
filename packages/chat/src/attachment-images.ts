// The transcript's reading of a user message's images (plan helm-attachments, stage C). SSE and
// `HelmState` keep only an image's `mimeType`, so the bubble reads its bytes through the
// conversation's image route (`ConversationsChannel.attachment`) into a blob for an `<img>`.
//
// Reads go one at a time, so a reload of a chat with many images does not open a request each.
// Pi emits a user message before it appends it to the session file, so the bubble asks only once
// the message is no longer open (`openMessageKey`), and a 404 is asked once more after a second.
// A blob read stays for the reader's life (one log), so a row the window mounts again shows it at
// once; a failed read is forgotten, so a later mount asks again, and the bubble shows the
// placeholder meanwhile. A queued read whose callers all left (their rows unmounted, or the log
// disposed the reader) is skipped, and a read that takes over `IMAGE_READ_TIMEOUT_MS` is aborted,
// so one stuck request cannot hold the queue. Plain TS without Solid.
//
// Example: a reload of a chat whose first message carries two screenshots shows two
// placeholders; the reader asks `images/<timestamp>/1`, then `images/<timestamp>/2`, and each
// placeholder turns into its picture as its read lands.

import type { ConversationAttachmentRead, ConversationAttachmentTarget } from "./binding";

/** How long a 404 waits before it is asked once more. */
export const IMAGE_NOT_FOUND_RETRY_MS = 1000;

/** How long one image request may take before it is aborted and the queue moves on. */
export const IMAGE_READ_TIMEOUT_MS = 30_000;

/**
 * One attachment read through `read`, aborted after `IMAGE_READ_TIMEOUT_MS` or on `controller`'s
 * abort: it then answers a failure, also when `read` ignores the signal.
 */
export async function timedAttachmentRead(
  read: (
    target: ConversationAttachmentTarget,
    signal: AbortSignal,
  ) => Promise<ConversationAttachmentRead>,
  target: ConversationAttachmentTarget,
  controller: AbortController = new AbortController(),
): Promise<ConversationAttachmentRead> {
  const timer = setTimeout(() => controller.abort("the read timed out"), IMAGE_READ_TIMEOUT_MS);
  try {
    return await Promise.race([
      read(target, controller.signal),
      new Promise<ConversationAttachmentRead>((resolve) => {
        controller.signal.addEventListener(
          "abort",
          () =>
            resolve({
              ok: false,
              notFound: false,
              message:
                typeof controller.signal.reason === "string"
                  ? controller.signal.reason
                  : "the read was stopped",
            }),
          { once: true },
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export interface ImageReader {
  /**
   * The image block at content `index` of the user message stamped `timestamp`; null when unread.
   * `signal` aborts when the caller leaves: a read still queued that no caller waits for is skipped.
   */
  image(timestamp: number, index: number, signal?: AbortSignal): Promise<Blob | null>;
  /** Ends the reader: queued reads are skipped and the running one is aborted. */
  dispose(): void;
}

/**
 * A reader over `read` (one conversation's image route), which aborts its request on `signal`.
 * `wait` stands in for the retry's timer in tests.
 */
export function createImageReader(
  read: (
    target: ConversationAttachmentTarget,
    signal: AbortSignal,
  ) => Promise<ConversationAttachmentRead>,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): ImageReader {
  // Each image's read and how many callers wait for it.
  const entries = new Map<string, { blob: Promise<Blob | null>; callers: number }>();
  // The read before the next one: each waits for it, so one runs at a time.
  let tail: Promise<unknown> = Promise.resolve();
  let disposed = false;
  let running: AbortController | null = null;
  const timed = async (
    target: ConversationAttachmentTarget,
  ): Promise<ConversationAttachmentRead> => {
    const controller = new AbortController();
    running = controller;
    try {
      return await timedAttachmentRead(read, target, controller);
    } finally {
      running = null;
    }
  };
  const fetchOne = async (
    timestamp: number,
    index: number,
    wanted: () => boolean,
  ): Promise<Blob | null> => {
    if (!wanted()) return null;
    const target = { kind: "image", timestamp, index } as const;
    let result = await timed(target);
    if (!result.ok && result.notFound) {
      await wait(IMAGE_NOT_FOUND_RETRY_MS);
      if (!wanted()) return null;
      result = await timed(target);
    }
    return result.ok ? result.blob : null;
  };
  return {
    image(timestamp, index, signal) {
      if (disposed) return Promise.resolve(null);
      const key = `${String(timestamp)}/${String(index)}`;
      let entry = entries.get(key);
      if (entry === undefined) {
        const made = { blob: Promise.resolve<Blob | null>(null), callers: 0 };
        made.blob = tail
          .then(() => fetchOne(timestamp, index, () => !disposed && made.callers > 0))
          .catch(() => null);
        tail = made.blob;
        entries.set(key, made);
        void made.blob.then((blob) => {
          if (blob === null && entries.get(key) === made) entries.delete(key);
        });
        entry = made;
      }
      if (signal?.aborted !== true) {
        const waiting = entry;
        waiting.callers += 1;
        signal?.addEventListener(
          "abort",
          () => {
            waiting.callers -= 1;
          },
          { once: true },
        );
      }
      return entry.blob;
    },
    dispose() {
      disposed = true;
      running?.abort();
    },
  };
}
