/**
 * `@karst/nf-interpreter/instance`: what a host's invocation plumbing shares with the linked runtime.
 * Interpreted instances are created by `instantiateSharedInterpreter` over a host-composed execution.
 */
import type { InvocationFrame } from "../evaluator/invocation-frame";

/** The host's async-context carrier of the current invocation frame. */
export interface InvocationFrameCarrier {
  run<T>(frame: InvocationFrame, operation: () => T): T;
  current(): InvocationFrame | undefined;
  /**
   * A host without an async context: keep `frame`'s request token admitted after its request
   * ended, while `isAdmitted` holds, so the invocation's tail runs on it. Throws for a frame that
   * never ran.
   */
  retain?(frame: InvocationFrame, isAdmitted: () => boolean): void;
}

/** Authentic callback-boundary refusals, never inferred from diagnostic fields.
 * Only primitive identities survive with an escaped error or stale handle. */
export interface LinkedCallbackFault {
  readonly instanceId: string;
  readonly requestId: string | undefined;
}

const callbackFaults = new WeakMap<object, LinkedCallbackFault>();

/** Mark `error` as a linked callback refusal of `instanceId`, attributed to `requestId`. */
export function linkedCallbackRefusal<T extends Error>(
  error: T,
  instanceId: string,
  requestId: string | undefined,
): T {
  callbackFaults.set(error, Object.freeze({ instanceId, requestId }));
  return error;
}

export function linkedCallbackFaultOf(error: unknown): LinkedCallbackFault | undefined {
  return typeof error === "object" && error !== null ? callbackFaults.get(error) : undefined;
}
