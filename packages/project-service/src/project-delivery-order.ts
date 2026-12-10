/** Commands and their durable tails share one process-local order per lifecycle owner. */
const tails = new Map<object | string, Promise<void>>();

export function serializeProjectDelivery<T>(
  key: object | string,
  operation: () => Promise<T>,
): Promise<T> {
  const prior = tails.get(key) ?? Promise.resolve();
  const run = prior.then(operation, operation);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  tails.set(key, tail);
  void tail.then(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });
  return run;
}

export async function awaitProjectDelivery(key: object | string): Promise<void> {
  await tails.get(key);
}
