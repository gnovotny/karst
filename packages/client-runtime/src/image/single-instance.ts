import { ClientExecutionError } from "../execution-error";

const SENTINEL = Symbol.for("karst.solid");
const INSTANCE: object = { tag: "karst.client-executor" };

export function assertSingleReactiveInstance(): void {
  const g = globalThis as Record<PropertyKey, unknown>;
  const existing = g[SENTINEL];
  if (existing !== undefined && existing !== INSTANCE) {
    throw new ClientExecutionError(
      "KST_DUPLICATE_REACTIVE_LIBRARY",
      "two reactive library instances in one document",
      "system",
      { kind: "instance" },
    );
  }
  g[SENTINEL] = INSTANCE;
}

export function resetSingleInstanceForTests(): void {
  delete (globalThis as Record<PropertyKey, unknown>)[SENTINEL];
}

// Write the sentinel at library evaluation so two copies cannot both finish
// evaluating before any boot runs. The barrel re-export alone leaves that
// window open.
assertSingleReactiveInstance();
