// Importless helpers shared by the page lifetime owner and its Worker endpoints.

export const SIGNAL_NUMBERS = Object.freeze({ SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 });

/**
 * The deliverable signal `raw` names, by name or by number: its name, 0 for the liveness probe,
 * undefined for anything the runtime cannot deliver.
 */
export function deliverableSignal(raw) {
  const text = String(raw);
  if (!/^\d+$/u.test(text)) return Object.hasOwn(SIGNAL_NUMBERS, text) ? text : undefined;
  const number = Number(text);
  if (number === 0) return 0;
  return Object.keys(SIGNAL_NUMBERS).find((name) => SIGNAL_NUMBERS[name] === number);
}

/** A fresh pid counter. Slot 0 starts at 1, so the root process is pid 1. */
export function createPidCounter() {
  const counter = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  Atomics.store(new Int32Array(counter), 0, 1);
  return counter;
}

/** Allocates a pid synchronously from any realm holding the counter. */
export function allocatePid(counter) {
  return Atomics.add(new Int32Array(counter), 0, 1);
}

/** A random 128-bit decimal nonce identifying a process lifetime. */
export function createStartTime() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value.toString(10);
}

export const INITIATOR_SIDE = 0;
export const ACCEPTOR_SIDE = 1;

/** The messages posted by each side of a directly connected port pair. */
export function createLinkCounts() {
  return new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT);
}

/** Counts a post only after it succeeds; clone failures leave the counter unchanged. */
export function postCounted(port, counts, side, message, transfer = []) {
  port.postMessage(message, transfer);
  Atomics.add(new Int32Array(counts), side, 1);
}

/**
 * A peer-gone event can overtake the peer's last messages on another port. A counted link
 * drains only after receiving every successful post, including a messageerror delivery.
 */
export function openLink(port, counts, side, { message, messageError, drained }) {
  const posted = new Int32Array(counts);
  const peer = 1 - side;
  let received = 0;
  let gone = false;
  let open = true;
  const check = () => {
    // Wrapping Int32 arithmetic also handles a long-lived pair passing 2^31 posts.
    if (!open || !gone || ((Atomics.load(posted, peer) - received) | 0) > 0) return;
    open = false;
    drained();
  };
  const receive = (handler) => (event) => {
    received = (received + 1) | 0;
    if (!open) return;
    handler(event.data);
    check();
  };
  port.addEventListener("message", receive(message));
  port.addEventListener(
    "messageerror",
    receive(() => messageError()),
  );
  port.start();
  return {
    post(data, transfer = []) {
      if (open) postCounted(port, counts, side, data, transfer);
    },
    peerGone() {
      gone = true;
      check();
    },
    close() {
      open = false;
      port.close();
    },
  };
}
