/** Synchronous parser scopes never retain an observer across an await. */
let currentObserver: (() => void) | undefined;

export function observeSourceParsing<T>(observe: (() => void) | undefined, operation: () => T): T {
  const previous = currentObserver;
  if (observe !== undefined) currentObserver = observe;
  try {
    return operation();
  } finally {
    currentObserver = previous;
  }
}

/** Called immediately before each actual compiler parser invocation. */
export function recordSourceParse(): void {
  currentObserver?.();
}
