/**
 * Whether this document's native hydration is still claiming server nodes.
 * Client-only content (`ClientOnlyAfterHydration`) waits on it.
 *
 * The hydration session (`hydration.ts`) begins it when native `hydrate` starts and ends it with
 * the session's own full outcome: `true` once native hydration ended with every server node
 * claimed, `false` when it failed (the hydrating tree is reported and rolled back, so its
 * client-only content never renders). `boot.ts` ends it `false` when `hydrate` itself threw.
 *
 * Dependency-free on purpose: `client-only.ts` imports it and must bundle for the server too.
 */

let pending:
  | { readonly settled: Promise<boolean>; readonly resolve: (ok: boolean) => void }
  | undefined;

export function beginDocumentHydration(): void {
  if (pending !== undefined) return;
  let resolve!: (ok: boolean) => void;
  const settled = new Promise<boolean>((done) => {
    resolve = done;
  });
  pending = { settled, resolve };
}

/** Idempotent: the first end after a begin wins. */
export function endDocumentHydration(ok: boolean): void {
  const current = pending;
  if (current === undefined) return;
  pending = undefined;
  current.resolve(ok);
}

/**
 * `undefined` when no document hydration is in progress (a CSR document, or hydration already
 * ended): client-only content may render now. Otherwise settles `true` once hydration ended
 * cleanly, `false` when it failed.
 */
export function documentHydrationPending(): Promise<boolean> | undefined {
  return pending?.settled;
}
