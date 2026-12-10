/** Serves the agent pack prefetch on `scope` (the prefetch Worker's global, or a test's fake). */
export function servePrefetch(scope: {
  onmessage: ((event: { data: unknown }) => Promise<void>) | null;
  postMessage(data: unknown): void;
}): void;
