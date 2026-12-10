/** The image's own `solid-js` boundary key (see `claimant-boundary.ts`). */

import { createRoot, getOwner, runWithOwner } from "solid-js";
import { createErrorBoundary } from "solid-js/internal";
import { isServer } from "@solidjs/web";

import { boundaryKey, type BoundaryRuntime } from "../claimant-boundary";

const runtime: BoundaryRuntime = {
  createRoot,
  createErrorBoundary: createErrorBoundary as BoundaryRuntime["createErrorBoundary"],
  getOwner,
  runWithOwner: runWithOwner as BoundaryRuntime["runWithOwner"],
};

/**
 * Probed once, at module evaluation: the probe builds an ownerless root, which rc.15 refuses inside
 * an effect callback (`PRIMITIVE_IN_EFFECT_CALLBACK`), and a lazy probe ran in whatever context first
 * asked for the key. Not on the server: a server render imports this graph (`Program`
 * renders its fallback there) but its Solid entry has no kernel `Boundary` records to probe, and
 * nothing that reads the key (client slot bodies, retained children, route error owners) runs there.
 */
const KEY: symbol | undefined = isServer ? undefined : boundaryKey(runtime);

/** The kernel's `BOUNDARY` context key for the `solid-js` this image runs on. Client only. */
export function imageBoundaryKey(): symbol {
  if (KEY === undefined)
    throw new Error(
      "the Solid boundary key is client-only; the server Solid entry has no kernel boundaries",
    );
  return KEY;
}
