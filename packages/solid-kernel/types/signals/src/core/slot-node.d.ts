import type { Computed } from "./types.js";
import type { MemoOptions, SourceAccessor } from "../signals.js";
/** Same node object as a memo; nothing extra is allocated per read. */
export interface SlotNode<T> extends Computed<T> {
}
/**
 * Thrown when {@link swapSlotBody} is given a memo that was not created by
 * {@link createSlotNode}. The lane maps this to a coded diagnostic (2b Task 1 D3).
 */
export declare class NotASlotNodeError extends Error {
    constructor();
}
export declare function createSlotNode<T>(body: (prev?: T) => T | PromiseLike<T>, options?: MemoOptions<T>): SlotNode<T>;
export declare function swapSlotBody<T>(node: SlotNode<T>, body: (prev?: T) => T | PromiseLike<T>): void;
/**
 * Recompute `node` now if it is dirty, as a tracked read's pull does (`pullComputed`); an untracked
 * read (a component or module-scope body) otherwise serves its last value until the heap reaches it.
 */
export declare function pullSlotNode<T>(node: SlotNode<T>): void;
export declare function slotAccessor<T>(node: SlotNode<T>): SourceAccessor<T>;
