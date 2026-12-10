import type { NormNode } from "@karst/nf-core";

import { InterpError, isInterpreterHostAbort } from "./errors";
import type { AllocHook, FuelMeter } from "./meter";

export interface InstanceActivationContext {
  readonly meter: FuelMeter;
  readonly alloc?: AllocHook;
  readonly cancelled: () => boolean;
}

/**
 * Host-owned identity for one complete linked call tree. The interpreter
 * retains this exact object through internal calls and callback re-entry; it
 * never clones it or exposes a mutable current-frame register.
 */
export interface InvocationFrame {
  readonly instanceId: string;
  readonly requestId: string;
  readonly capabilities: Readonly<Record<string, unknown>>;
  readonly meter: FuelMeter;
  readonly alloc?: AllocHook;
  readonly nowMs?: number;
  readonly cancelled: () => boolean;
  readonly transaction?: unknown;
  /**
   * With explicit frames: a new frame of this call tree, sharing its meters. A host without an
   * async carrier resumes a frame's continuations under the token recorded for it, so code that
   * must resume under another token runs on a frame of its own. It drains with its invocation.
   */
  readonly derive?: () => InvocationFrame;
}

/**
 * Total cancellation read shared by activation, entry, and interpreter checkpoints. A coded host
 * abort the read throws (an invocation's tail past its deadline) passes through unchanged.
 */
export function checkCancellation(
  cancelled: () => boolean,
  cancelledDetail: string,
  node?: NormNode,
): void {
  let isCancelled: boolean;
  try {
    isCancelled = cancelled();
  } catch (error) {
    if (isInterpreterHostAbort(error)) throw error;
    throw new InterpError(
      "KST_INTERPRETER_EVALUATION_INVALID",
      "interpreter cancellation check failed",
      node,
    );
  }
  if (isCancelled)
    throw new InterpError("KST_INTERPRETER_EVALUATION_INVALID", cancelledDetail, node);
}
