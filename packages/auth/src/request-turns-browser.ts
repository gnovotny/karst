// The browser release's `request-turns.ts`. browser-node's `AsyncLocalStorage` loses its store at
// the first `await`, so requests take turns and the storage is better-auth's single-threaded
// fallback (`@better-auth/core/async_hooks`' pure entry, which the release selects too): `run`
// keeps the store until its promise settles, which is exact while one request runs at a time.

export class AsyncLocalStorage<T> {
  #current: T | undefined;

  run<R>(store: T, work: () => R): R {
    const previous = this.#current;
    this.#current = store;
    let result: R;
    try {
      result = work();
    } catch (error) {
      this.#current = previous;
      throw error;
    }
    if (!(result instanceof Promise)) {
      this.#current = previous;
      return result;
    }
    return result.finally(() => {
      this.#current = previous;
    }) as R;
  }

  getStore(): T | undefined {
    return this.#current;
  }
}

let tail: Promise<unknown> = Promise.resolve();

/** Runs `work` after every earlier request's work has settled. */
export function requestTurn<T>(work: () => Promise<T>): Promise<T> {
  const turn = tail.then(work);
  tail = turn.catch(() => undefined);
  return turn;
}
