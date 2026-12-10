// packages/solid-kernel/web/delegated-event-slot.ts — Karst-authored.
// Late-bound hook around Solid's first actual delegated handler through the rest of
// that eventHandler traversal. Null means eventHandler invokes handlers unchanged.
// Not a solid-js / @solidjs/web / library export.

export type DelegatedEventExit = () => void;
export type DelegatedEventEnter = () => DelegatedEventExit;

let enter: DelegatedEventEnter | null = null;

export function setDelegatedEventEnter(next: DelegatedEventEnter | null): void {
  enter = next;
}

/**
 * eventHandler calls this when it is about to invoke the first `$$type` handler
 * of a traversal. The returned closer stays open across the stock iterative
 * walk (child then parent, including Portal/`_$host` continuation) and is run
 * from eventHandler's `finally`, including when a handler throws.
 */
export function beginDelegatedEvent(): DelegatedEventExit | undefined {
  return enter?.();
}
