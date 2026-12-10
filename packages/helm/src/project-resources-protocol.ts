/**
 * `GET /__karst/project/resources` (`docs/specs/helm.md#browser-routes`): the Node runtime's resource
 * sample for Helm's footer and Resources tab, in the shape the karstbox page sends over its bridge
 * (`ResourceSampleV1`, `karstbox-bridge.ts`) with the Node figures. The service builds it with these
 * types; Helm parses it closed (`panel/resources-route.ts`).
 *
 * The route needs an issued client and, with auth enabled, an author, as Logs does. It answers 404
 * under the browser runtime profile, whose page samples resources itself.
 */
import type { Figure } from "@karst/client-runtime/karstbox-bridge";

export type { Figure };

export const PROJECT_RESOURCES_PATH = "/__karst/project/resources";

/** One Karst process (`process`) or one of the service's Worker threads (`thread`). */
export interface NodeResourceProcessV1 {
  /** A service-local launch id (`service`, `authoring`, `pi`, `app-server-2`, `checker-1`), never a pid. */
  readonly key: string;
  readonly kind: "process" | "thread";
  readonly label: string;
  /** A process's resident set size; a thread's used V8 heap. */
  readonly memoryBytes: Figure<number>;
  /** A process's CPU time over the last interval, 100 being one core: present on `process` rows. */
  readonly cpuPercentOfCore?: Figure<number>;
  /** A thread's event-loop utilization over the last interval, 0 to 100: present on `thread` rows. */
  readonly busyPercent?: Figure<number>;
}

export interface NodeResourceSampleV1 {
  /** Wall ms the sample was assembled. */
  readonly at: number;
  readonly runtime: "node";
  readonly machine: {
    /** The machine's logical CPUs, which `cpuPercent` is shared across. */
    readonly logicalCores: number;
    /** Every logical CPU together, 0 to 100. */
    readonly cpuPercent: Figure<number>;
    /**
     * `linux`: `MemTotal - MemAvailable`, which Helm warns on. `fallback` (elsewhere): total less
     * free memory, which counts reclaimable caches as used, so Helm shows it with no warning level.
     */
    readonly memory: Figure<{
      readonly usedBytes: number;
      readonly totalBytes: number;
      readonly source: "linux" | "fallback";
    }>;
  };
  /** The service first, its Worker threads, then the processes authoring started. */
  readonly processes: readonly NodeResourceProcessV1[];
}
