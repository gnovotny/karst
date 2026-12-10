/**
 * Set by the catalog (`preview-hold.tsx` `outsideHandler`) on a key pressed in Helm that an app's
 * open dialog default-prevented only to stay open, when nothing had prevented it before.
 */
const HOST_INPUT_KEPT = Symbol.for("karst.host-input-kept.v1");

/** A key event as the rule reads it. */
export interface KeyTakenEvent {
  readonly defaultPrevented: boolean;
  readonly [HOST_INPUT_KEPT]?: true;
}

/**
 * Whether something already took the key, so a window listener of Helm leaves it: its default was
 * prevented, other than by an app's open dialog keeping it from its own layer.
 */
export function keyTaken(event: KeyTakenEvent): boolean {
  return event.defaultPrevented && event[HOST_INPUT_KEPT] !== true;
}
