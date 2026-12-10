import type { SharedByteChannelHold } from "@karst/os/shared-channel";

/**
 * browser-node's event loop counts neither MessagePorts nor `Atomics.waitAsync` as live work, so a
 * process whose only outstanding work is a broker request, an open listener or connection, an HTTP
 * serving or a ring wait would exit. `hold()` keeps the loop alive until the returned release runs:
 * a long timer, as boot's `pending` uses. Release is idempotent; call it exactly when the work ends,
 * because a leaked hold keeps a finished process alive.
 */
export const hold: SharedByteChannelHold = () => {
  let timer: ReturnType<typeof setInterval> | undefined = setInterval(noop, 2 ** 30);
  return () => {
    if (timer === undefined) return;
    clearInterval(timer);
    timer = undefined;
  };
};

function noop(): void {}
