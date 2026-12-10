export interface ShutdownWait {
  readonly wait: Promise<void>;
  cancel(): void;
}

export function nodeWaitForShutdown(): ShutdownWait {
  let onSignal: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    onSignal = (): void => {
      resolve();
    };
    // Keep the handler through this signal dispatch: Pi's signal-exit listener
    // re-sends SIGTERM if ours disappears before it runs. cancel() removes it later.
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  });
  return Object.freeze({
    wait,
    cancel(): void {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    },
  });
}
