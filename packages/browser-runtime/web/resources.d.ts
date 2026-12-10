import type { GuestLateness, RuntimeGuests } from "./runtime.js";

export const PRESSURE_STALE_MS: number;
export const TICK_MS: number;
export const TAB_INTERVAL_MS: number;
export const FOOTER_REPEAT_MS: number;
export const LATENESS_INTERVAL_MS: number;
export const LATENESS_REPORT_MS: number;
export const LATENESS_OVERDUE_MS: number;

/** A figure, or why there is none (`ResourceSampleV1` in `client-runtime/src/karstbox-bridge.ts`). */
export type Figure<T> =
  | { readonly value: T; readonly at: number }
  | {
      readonly missing: "measuring" | "not-reported" | "unavailable" | "unsupported";
      readonly detail?: string;
    };

export interface ResourceSample {
  readonly at: number;
  readonly runtime: "karstbox";
  readonly machine: {
    readonly pressure: Figure<"nominal" | "fair" | "serious" | "critical">;
  };
  /** The page's `performance.memory.jsHeapSizeLimit`. */
  readonly heapLimitBytes: Figure<number>;
  readonly processes: readonly {
    readonly key: string;
    readonly kind: "process" | "thread" | "page" | "other";
    readonly label: string;
    readonly memoryBytes: Figure<number>;
    /** While lateness runs: the worst lateness, or a lower bound (`atLeast`) for a silent guest. */
    readonly late?: Figure<Lateness>;
  }[];
}

export interface Lateness {
  readonly ms: number;
  readonly atLeast: boolean;
}

export function latenessFigure(entry: GuestLateness | undefined, at: number): Figure<Lateness>;

/** One entry of `measureUserAgentSpecificMemory()`'s result. */
export interface MemoryAttribution {
  readonly url?: string;
  readonly scope?: string;
}
export interface MemoryMeasurement {
  readonly bytes: number;
  readonly breakdown: readonly {
    readonly bytes: number;
    readonly attribution: readonly MemoryAttribution[];
    readonly types?: readonly string[];
  }[];
}

export function attributionKey(attribution: MemoryAttribution, generation: number): string;
export function attributeMemory(result: MemoryMeasurement, generation: number): Map<string, number>;

export interface PressureObserverLike {
  observe(source: "cpu"): Promise<void> | void;
}

export interface ResourceMonitor {
  /** The lifecycle screen is `running` (true) or not: the memory loop runs only while it is. */
  running(on: boolean): void;
  /** The editor's subscription; the page sets `off` whenever the bridge's binding resets. */
  subscribe(mode: "footer" | "tab" | "off"): void;
  sample(): ResourceSample;
}

export function createResourceMonitor(options: {
  readonly runtime: () => RuntimeGuests | undefined;
  readonly post: (sample: ResourceSample) => void;
  readonly measure?: () => Promise<MemoryMeasurement>;
  readonly Pressure?: new (
    callback: (records: readonly { readonly state: string }[]) => void,
    options: { readonly sampleInterval: number },
  ) => PressureObserverLike;
  readonly document?: {
    readonly visibilityState: string;
    addEventListener?(type: "visibilitychange", listener: () => void): void;
  };
  readonly now?: () => number;
  readonly heapLimit?: () => number | undefined;
}): ResourceMonitor;
