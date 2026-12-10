/**
 * The boundary mode a test opens the runtime in: `KARST_BOUNDARY_MODE`, which every lane sets
 * (`direct`, `vitest.shared.ts`; `loopback` in `pnpm test:loopback`, where the boundary's suites run
 * with every member crossing a `MessageChannel`). These suites compose the runtime in process, so
 * they have no `worker` mode.
 */
import type { SameThreadBoundaryModeV1 } from "../../src/boundary-mode.js";

export function testBoundaryMode(): SameThreadBoundaryModeV1 {
  const mode = process.env.KARST_BOUNDARY_MODE ?? "direct";
  if (mode !== "direct" && mode !== "loopback")
    throw new TypeError(`KARST_BOUNDARY_MODE must be direct or loopback, not ${mode}`);
  return mode;
}
