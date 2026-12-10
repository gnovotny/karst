import type { InvocationHandle, ProjectInvocationInput } from "./invocation-runtime";

export interface InvocationProjectionRuntime {
  projectInvocation<Args extends readonly unknown[], Result>(
    input: ProjectInvocationInput<Args, Result>,
  ): InvocationHandle<Args, Result>;
}

export type {
  ProjectInvocationInput,
  SubmissionSuccessorHandle,
  SubmissionSuccessorInput,
} from "./invocation-runtime";
export type { InstanceKey } from "./instance-key";

export interface InvocationStateStorePort {
  has(id: string): boolean;
  isReadonlySignal(id: string): boolean;
  write(id: string, value: unknown): void;
}

export interface InvocationStateAttachment {
  readonly handle: InvocationHandle;
  readonly detach: () => void;
}

/**
 * Post-patch host port: attach first, then seed from the exact current
 * occurrence envelope. No listener exists if the readonly node is not live or
 * if its initial host write fails.
 */
export function attachInvocationStateNode(
  store: InvocationStateStorePort,
  nodeId: string,
  handle: InvocationHandle,
): InvocationStateAttachment {
  if (!store.has(nodeId) || !store.isReadonlySignal(nodeId)) {
    throw new Error(
      `invocation state projection node is not a committed readonly signal: ${nodeId}`,
    );
  }
  let active = true;
  const unsubscribe = handle.onStateChange((state) => {
    if (active && store.has(nodeId) && store.isReadonlySignal(nodeId)) {
      store.write(nodeId, state);
    }
  });
  const detach = (): void => {
    if (!active) return;
    active = false;
    unsubscribe();
  };
  try {
    store.write(nodeId, handle.state);
  } catch (error) {
    detach();
    throw error;
  }
  return Object.freeze({ handle, detach });
}

/** The sole public adapter for exact-owner invocation attachment. */
export function projectInvocation<Args extends readonly unknown[], Result>(
  runtime: InvocationProjectionRuntime,
  input: ProjectInvocationInput<Args, Result>,
): InvocationHandle<Args, Result> {
  return runtime.projectInvocation(input);
}
