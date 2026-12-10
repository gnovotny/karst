/** Narrow test store for invocation/submission state-node attachment. */
import type { InvocationStateStorePort } from "../src/invocation-projection";

interface FakeSignalNode {
  readonly id: string;
  readonly kind: "signal";
  readonly owner?: unknown;
  readonly readonly?: boolean;
  readonly initial: unknown;
}

interface FakeStorePatch {
  readonly add?: readonly FakeSignalNode[];
  readonly remove?: readonly string[];
}

interface FakeSignalRecord {
  readonly readonly: boolean;
  value: unknown;
}

export class FakeStore implements InvocationStateStorePort {
  readonly #signals = new Map<string, FakeSignalRecord>();

  apply(patch: FakeStorePatch): void {
    for (const id of patch.remove ?? []) this.#signals.delete(id);
    for (const node of patch.add ?? []) {
      this.#signals.set(node.id, {
        readonly: node.readonly === true,
        value: node.initial,
      });
    }
  }

  has(id: string): boolean {
    return this.#signals.has(id);
  }

  read(id: string): unknown {
    return this.#signals.get(id)?.value;
  }

  write(id: string, value: unknown): void {
    const signal = this.#signals.get(id);
    if (signal !== undefined) signal.value = value;
  }

  isReadonlySignal(id: string): boolean {
    return this.#signals.get(id)?.readonly === true;
  }
}
