// packages/solid-kernel/signals/src/core/slot-node.ts — Karst-authored. Native slot node.
// Late-bound: the package barrel
// re-exports this module; a core-floor bundle that never imports the names does not retain it.
// Not wiring/slot.ts (that file is the journal hook).

import {
  REACTIVE_CHECK,
  REACTIVE_DIRTY,
  REACTIVE_DISPOSED,
  $REFRESH
} from "./constants.js";
import { computed, prepareComputed, read } from "./core.js";
import { insertIntoHeap } from "./heap.js";
import { dirtyQueue, schedule } from "./scheduler.js";
import type { Computed } from "./types.js";
import type { MemoOptions, SourceAccessor } from "../signals.js";

/** Same node object as a memo; nothing extra is allocated per read. */
export interface SlotNode<T> extends Computed<T> {}

const SLOT_NODES = new WeakSet<object>();

/**
 * Thrown when {@link swapSlotBody} is given a memo that was not created by
 * {@link createSlotNode}. The lane maps this to a coded diagnostic (2b Task 1 D3).
 */
export class NotASlotNodeError extends Error {
  constructor() {
    super("swapSlotBody requires a node created by createSlotNode");
    this.name = "NotASlotNodeError";
  }
}

export function createSlotNode<T>(
  body: (prev?: T) => T | PromiseLike<T>,
  options?: MemoOptions<T>
): SlotNode<T> {
  const node = computed(body, options) as SlotNode<T>;
  SLOT_NODES.add(node);
  return node;
}

export function swapSlotBody<T>(
  node: SlotNode<T>,
  body: (prev?: T) => T | PromiseLike<T>
): void {
  if (!SLOT_NODES.has(node)) throw new NotASlotNodeError();
  node._fn = body as Computed<T>["_fn"];
  if (node._flags & REACTIVE_DISPOSED) return;
  // Same scheduler path as refresh() of a computed: mark dirty, heap-insert, schedule. A staged
  // manual write does not refuse the re-run (A34 rule B, as in `markRefresh`).
  // Not a re-ask — the function changed — so REACTIVE_REASK is left unset.
  node._flags = (node._flags & ~REACTIVE_CHECK) | REACTIVE_DIRTY;
  insertIntoHeap(node, dirtyQueue);
  schedule();
}

/**
 * Recompute `node` now if it is dirty, as a tracked read's pull does (`pullComputed`); an untracked
 * read (a component or module-scope body) otherwise serves its last value until the heap reaches it.
 */
export function pullSlotNode<T>(node: SlotNode<T>): void {
  if (!SLOT_NODES.has(node)) throw new NotASlotNodeError();
  prepareComputed(node as Computed<unknown>, true);
}

export function slotAccessor<T>(node: SlotNode<T>): SourceAccessor<T> {
  const fn = read.bind(null, node as never) as SourceAccessor<T>;
  (fn as unknown as { [$REFRESH]: SlotNode<T> })[$REFRESH] = node;
  return fn;
}
