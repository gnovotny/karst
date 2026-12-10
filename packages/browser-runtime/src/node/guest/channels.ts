// Named `MessagePort`s the page hands to a program running in this worker.
//
// Everything else the page can say to a program goes through its stdio, and a control protocol
// multiplexed onto stdout is fine right up until the program prints something unexpected —
// which for a shell is not a hypothetical. A port avoids the question: structured clone,
// transferables, its own ordering, and no framing to get wrong.
//
// The page opens a channel before it starts the program (`takeChannel`).

import { KIND_CHAN } from "../shared/wire/kinds";
import { makeDispatcher } from "../shared/wire/router";
import { channelAttachment, type ChanAttachment, type ChanCall } from "../shared/wire/channels";
import { call as wireCall, wire } from "./port";
import { refOperation } from "./keepalive";

const ready = new Map<string, MessagePort>();
const listeners = new Map<string, Set<(value: unknown) => void>>();

// Its own kind, registered here rather than folded into the control handler, so the
// module that owns the map is the module that fills it.
wire.router.register(
  KIND_CHAN,
  makeDispatcher<ChanCall>(KIND_CHAN, async (call, _parts, attachments) => {
    if (call.op === "chan.event") {
      const value = channelAttachment(attachments, call.valueAttachment);
      for (const listener of [...(listeners.get(call.name) ?? [])]) listener(value);
      return;
    }
    if (call.op !== "chan.open") {
      // `chan.request` runs in the other direction; nothing answers it here.
      throw Object.assign(new Error(`ENOSYS: ${call.op} is not answered by the worker`), {
        code: "ENOSYS",
      });
    }
    const port = attachments[0] as MessagePort | undefined;
    if (!port) {
      throw Object.assign(new Error(`chan.open("${call.name}") carried no port`), {
        code: "EINVAL",
      });
    }
    ready.set(call.name, port);
  }),
);

/**
 * The port opened under `name` **if it is already here**, and undefined otherwise.
 *
 * It exists for one case: `worker_threads.parentPort` has
 * to be a real port on the first line the module runs, and a promise cannot be. That is sound
 * because of an ordering the page controls — `chan.open` is awaited, so a channel opened before
 * `ctl.execute` is already in `ready` by the time the module is required.
 */
export function takeChannel(name: string): MessagePort | undefined {
  const already = ready.get(name);
  if (already) ready.delete(name);
  return already;
}

/** Ask the host with one structured-clone payload, including nested transferable handles. */
export async function request<T>(
  name: string,
  args: unknown,
  transfer: readonly Transferable[] = [],
): Promise<T> {
  const release = refOperation();
  try {
    const answer = await wireCall<ChanAttachment>(
      KIND_CHAN,
      { op: "chan.request", name, valueAttachment: transfer.length },
      { transfer, attach: [args] },
    );
    return channelAttachment(answer.attachments, answer.value.valueAttachment) as T;
  } finally {
    release();
  }
}

/** Subscribe to host events. Subscription itself does not hold the event loop open. */
export function on(name: string, listener: (value: unknown) => void): () => void {
  let entries = listeners.get(name);
  if (!entries) listeners.set(name, (entries = new Set()));
  entries.add(listener);
  return () => {
    entries.delete(listener);
    if (entries.size === 0 && listeners.get(name) === entries) listeners.delete(name);
  };
}
