// packages/solid-kernel/signals/src/wiring/cap.ts — Karst-authored. Terminal halt control.

// One module-private value brands the document-terminal control path. Callers can test identity
// through isPermanentReactiveHalt, but authored code cannot manufacture this value and trick patch
// transaction recovery into skipping rollback.
const permanentReactiveHalt = Object.freeze(new Error("reactive settling round limit exceeded"));

/** @internal The scheduler's terminal exit after the breached journal record is closed. */
export function throwPermanentReactiveHalt(): never {
  throw permanentReactiveHalt;
}

/** @internal Private executor control-flow test; exported through `solid-js/instrument` only. */
export function isPermanentReactiveHalt(error: unknown): boolean {
  return error === permanentReactiveHalt;
}
