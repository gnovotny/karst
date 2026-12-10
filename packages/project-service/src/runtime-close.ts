/**
 * The close order of an opened project runtime, one for a failed open and for `close()`
 * (`runtime.ts`, `closeOpened`). Each step is named; a step that completed is skipped when a failed
 * close is retried with the same `completed` set.
 */
export interface RuntimeCloseStepsV1 {
  /** Source observers and previews stop before programs close. */
  readonly previews: () => unknown;
  readonly programs: () => unknown;
  readonly templates: () => unknown;
  /** Helm, Pi first: its extension holds the socket the agent server closes. */
  readonly helm: () => unknown;
  /** A failed open only: refuse the control requests waiting for the full handler. */
  readonly refuseControl?: () => void;
  readonly control: () => unknown;
  readonly agent: () => unknown;
  readonly attachments: () => unknown;
  /** Awaited every time; the running dependency change ends before the session closes. */
  readonly dependencyTransactions: Promise<unknown>;
  readonly session: () => unknown;
  readonly worker: () => unknown;
  /** Absent when the open never touched the lifecycle. */
  readonly lifecycle?: () => unknown;
  /** The browser listener, then auth: no request reaches a closed account store. */
  readonly listener: () => unknown;
  readonly authorities: () => unknown;
}

export async function closeRuntimeInOrder(
  steps: RuntimeCloseStepsV1,
  completed: Set<string>,
  message: string,
): Promise<void> {
  const failures: unknown[] = [];
  const step = async (name: string, operation: (() => unknown) | undefined): Promise<void> => {
    if (operation === undefined || completed.has(name)) return;
    try {
      await operation();
      completed.add(name);
    } catch (error) {
      failures.push(error);
    }
  };
  await step("previews", steps.previews);
  await step("programs", steps.programs);
  await step("templates", steps.templates);
  await step("helm", steps.helm);
  steps.refuseControl?.();
  await step("control", steps.control);
  await step("agent", steps.agent);
  await step("attachments", steps.attachments);
  try {
    await steps.dependencyTransactions;
  } catch (error) {
    failures.push(error);
  }
  await step("session", steps.session);
  await step("worker", steps.worker);
  await step("lifecycle", steps.lifecycle);
  await step("listener", steps.listener);
  await step("authorities", steps.authorities);
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, message);
}
