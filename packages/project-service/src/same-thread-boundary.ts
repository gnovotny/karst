/**
 * Serving composed on authoring's own thread (`boundary-mode.ts`): `direct` calls, or `loopback`
 * over a real `MessageChannel`. `runtime.ts` loads this module only when no Worker composed serving.
 */
import { MessageChannel } from "node:worker_threads";

import { openServingEndV1 } from "./authoring-proxy.js";
import type { SameThreadBoundaryModeV1 } from "./boundary-mode.js";
import { composeServing, type ServingInputV1 } from "./compose-serving.js";
import type { ServingPortsV1 } from "./runtime-boundary.js";
import { openAuthoringEndV1 } from "./serving-proxy.js";

export function composeServingInMode(
  mode: SameThreadBoundaryModeV1,
  input: ServingInputV1,
): ServingPortsV1 {
  if (mode === "direct") return composeServing(input);
  const { port1, port2 } = new MessageChannel();
  // The ports hold no work of their own: the service's servers keep the process alive.
  port1.unref();
  port2.unref();
  const servingEnd = openServingEndV1(port2);
  const serving = composeServing({ ...input, authoring: servingEnd.authoring });
  return openAuthoringEndV1(port1, input.authoring, structuredClone(servingEnd.serve(serving)));
}
