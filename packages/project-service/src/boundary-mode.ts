/**
 * How the service's two sides reach each other:
 *
 * - `direct`: serving is composed on authoring's ports and each member is a call (the in-process
 *   test lanes select it explicitly);
 * - `loopback`: both sides stay on one thread, but every member crosses a real `MessageChannel`
 *   through `boundary-channel.ts`, so every value is structured-cloned and every call is
 *   asynchronous, as between threads. A CI lane runs the boundary's suites in it
 *   (`KARST_BOUNDARY_MODE=loopback`, `docs/guides/testing.md`). Authoring's test seams stay on
 *   authoring's side, so loopback carries every one;
 * - `worker` (the default, natively and under the browser runtime profile): serving on the main
 *   thread (`serving-thread.ts`), authoring in a Worker (`authoring-worker.ts`; a guest thread in
 *   the browser runtime), over the same channel. A Worker's input is data, so it refuses
 *   function-valued dependencies.
 *
 * `startNodeProjectService` reads `KARST_BOUNDARY_MODE` when its caller names no mode. This module
 * loads no side's composition: `same-thread-boundary.ts` composes the first two.
 */
import type { ServingDescriptionV1 } from "./authoring-proxy.js";
import type { BoundaryPortV1 } from "./boundary-channel.js";
import { projectRuntimeFailed } from "./diagnostics.js";

export const BOUNDARY_MODES_V1 = ["direct", "loopback", "worker"] as const;
export type BoundaryModeV1 = (typeof BOUNDARY_MODES_V1)[number];
/** The modes in which `open()` composes serving on its own thread. */
export type SameThreadBoundaryModeV1 = Exclude<BoundaryModeV1, "worker">;

/** Authoring's end in a Worker: its port, and the serving ports the main thread composed. */
export interface ServingEndV1 {
  readonly port: BoundaryPortV1;
  readonly serving: ServingDescriptionV1;
}

/** `KARST_BOUNDARY_MODE`; unset, `worker`. Any other value refuses with KST_RUNTIME_OPERATION_FAILED. */
export function boundaryModeOfEnvironmentV1(
  value: string | undefined = process.env.KARST_BOUNDARY_MODE,
): BoundaryModeV1 {
  if (value === undefined || value === "") return "worker";
  if ((BOUNDARY_MODES_V1 as readonly string[]).includes(value)) return value as BoundaryModeV1;
  throw projectRuntimeFailed(
    "boundary-mode",
    `KARST_BOUNDARY_MODE is ${JSON.stringify(value.slice(0, 64))}; it must be one of ${BOUNDARY_MODES_V1.join(", ")}`,
  );
}
