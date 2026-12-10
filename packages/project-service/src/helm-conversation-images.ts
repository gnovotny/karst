// The conversation image cap (`docs/specs/helm.md#transport`): every model call resends the images
// in context, and past the provider's image count or request size every later call fails until
// compaction, so a Helm chat holds at most 80 images and 24 MiB of image base64 over its whole tree.
//
// What the chat holds is what Pi's tree holds, plus what was forwarded and is not in the tree yet.
// Pi writes a user message to its tree at the message's `message_end`, so a steer forwarded during
// a turn is pending until Pi delivers it:
//
//     steer with 2 images, reply ok   pending 2   tree 0
//     Pi delivers it: message_end     pending 0   tree 2
//
// The tree's images are counted from the raw `get_tree` reply, where Karst's copy of Pi's RPC loop
// writes each image block's base64 length as `dataLength` (`pi-rpc-mode.js`). Counting the whole
// tree, abandoned branches included, overcounts the model's context, which errs safe.

/** Images a Helm chat holds over its whole tree. */
export const CONVERSATION_IMAGES_MAX = 80;
/** Base64 characters of image data a Helm chat holds over its whole tree. */
export const CONVERSATION_IMAGE_BASE64_MAX = 24 * 1024 * 1024;

export interface ImageTotals {
  readonly images: number;
  readonly base64: number;
}

const NONE: ImageTotals = Object.freeze({ images: 0, base64: 0 });

function add(left: ImageTotals, right: ImageTotals): ImageTotals {
  return { images: left.images + right.images, base64: left.base64 + right.base64 };
}

/**
 * Every image block in a raw `get_tree` reply's data: an object whose `type` is `image` and whose
 * `mimeType` is a string, wherever it sits (user messages, tool results, custom messages). Its
 * size is `dataLength`, or the length of `data` when a reply carries the bytes.
 */
export function treeImageTotals(data: unknown): ImageTotals {
  let images = 0;
  let base64 = 0;
  // A tree nests one level per entry, so it is walked without recursion.
  const stack: unknown[] = [data];
  while (stack.length > 0) {
    const value = stack.pop();
    if (value === null || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (const item of value) stack.push(item);
      continue;
    }
    const record = value as Record<string, unknown>;
    if (record.type === "image" && typeof record.mimeType === "string") {
      images += 1;
      base64 +=
        typeof record.dataLength === "number"
          ? record.dataLength
          : typeof record.data === "string"
            ? record.data.length
            : 0;
      continue;
    }
    for (const item of Object.values(record)) stack.push(item);
  }
  return { images, base64 };
}

/** The images of one message, as forwarded. */
export function imageTotalsOf(images: readonly { readonly data: string }[]): ImageTotals {
  return images.reduce((sum, image) => add(sum, { images: 1, base64: image.data.length }), NONE);
}

/** Which limit a chat holding `held` would pass by adding `message`; undefined within both. */
export function imageCapExceeded(
  held: ImageTotals,
  message: ImageTotals,
): "images" | "base64" | undefined {
  const total = add(held, message);
  if (total.images > CONVERSATION_IMAGES_MAX) return "images";
  if (total.base64 > CONVERSATION_IMAGE_BASE64_MAX) return "base64";
  return undefined;
}

interface PendingMessage extends ImageTotals {
  readonly sessionId: string;
  /** The message's text as Pi received it, host blocks included. */
  readonly message: string;
}

interface PendingEntry extends PendingMessage {
  /** Pi's success reply was read, so Pi took the message before any later event. */
  accepted: boolean;
}

/** Whether Pi's user message `text` is `pending`'s message, which Pi may extend with blocks after it. */
function sameMessage(pending: PendingMessage, text: string): boolean {
  return text === pending.message || text.startsWith(`${pending.message}\n\n`);
}

/**
 * Images forwarded to one Pi process and not yet in its tree, per message. A message enters as it
 * is written to Pi, since its `message_end` can be read before Pi's reply, and is withdrawn when
 * Pi's own reply refuses it, so a refused start adds nothing. It leaves whole at its user
 * `message_end`, whatever images Pi kept. An `agent_settled` read while Pi's queue is empty drops
 * every message Pi accepted (an `abort` leaves the queue, for the next run to deliver), but not
 * one still waiting for its reply: Pi may have read it after it settled, so it is yet to be
 * delivered. A timeout or a reply that names no command leaves a message counted until its
 * `message_end` or Pi's exit, which errs safe. A `clear_queue` during a run drops nothing: Pi takes
 * a steer off its queue (a `queue_update` without it) and awaits its image normalisation before
 * its `message_start` and `message_end`, so a `clear_queue` landing in between does not stop its
 * delivery; a message it did clear leaves at that run's settle, which errs safe. A `clear_queue`
 * while Pi has no run is an empty settle (`HelmSession.queueCleared`). Everything goes, by
 * construction, when Pi exits; a message of another session does not count.
 *
 *     steer with 2 images written    pending 2   (not accepted)
 *     Pi replies success             pending 2   (accepted)
 *     queue_update without it        pending 2   Pi normalises its images
 *     clear_queue                    pending 2
 *     message_start, message_end     pending 0   tree 2
 */
export class PendingImages {
  private messages: PendingEntry[] = [];

  /** A message written to Pi; the returned handle marks or withdraws it on Pi's reply. */
  forwarded(message: PendingMessage): PendingMessage {
    const entry: PendingEntry = { ...message, accepted: false };
    if (message.images > 0) this.messages.push(entry);
    return entry;
  }

  /** Pi's success reply to `message`. */
  accepted(message: PendingMessage): void {
    const entry = this.messages.find((pending) => pending === message);
    if (entry !== undefined) entry.accepted = true;
  }

  /** Pi's reply to `message` refused it. */
  withdrawn(message: PendingMessage): void {
    this.messages = this.messages.filter((pending) => pending !== message);
  }

  /** Pi wrote a user message to its tree: the first pending one it is leaves. */
  delivered(text: string): void {
    const at = this.messages.findIndex((pending) => sameMessage(pending, text));
    if (at >= 0) this.messages.splice(at, 1);
  }

  /** Pi settled with an empty queue: every message it took was delivered or dropped. */
  settledEmpty(): void {
    this.messages = this.messages.filter((pending) => !pending.accepted);
  }

  totals(sessionId: string): ImageTotals {
    return this.messages
      .filter((pending) => pending.sessionId === sessionId)
      .reduce<ImageTotals>(add, NONE);
  }
}
