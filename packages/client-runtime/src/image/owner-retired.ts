import { isDisposed } from "solid-js";

/** The kernel's parked-frame flag (`solid-kernel` `constants.ts` `REACTIVE_ZOMBIE`). */
const REACTIVE_ZOMBIE = 1 << 5;

/**
 * Whether `owner` is disposed or parked. A re-run parks its previous frame's child owners as
 * zombies and disposes them only when it commits, so a parked owner is already superseded by the
 * run that parked it. rc.15 `isDisposed` reports only disposal.
 */
export function isRetired(owner: object): boolean {
  return (
    isDisposed(owner as never) ||
    (((owner as { readonly _flags?: number })._flags ?? 0) & REACTIVE_ZOMBIE) !== 0
  );
}
