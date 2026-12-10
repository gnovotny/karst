/**
 * The service's idle hook. Every authoring gate mutation (assessment, commit, recovery, accepted
 * delivery, dependency change; `createMutationGateCounterV1`) holds the process busy. Once none has
 * run for `SERVICE_IDLE_MS`, the hook fires once: on Linux glibc it returns free malloc memory to
 * the system. An edit burst pays nothing; the first edit after an idle period pays at most the page
 * faults of the memory it reuses.
 */
import { workMark } from "@karst/crypto/work";

/**
 * Long enough to span the gaps inside an edit burst, and V8 takes about as long to return its own
 * idle pages (measured).
 */
export const SERVICE_IDLE_MS = 30_000;

export interface ServiceIdleV1 {
  /** Mark work in flight until the returned release runs; the idle period restarts after it. */
  busy(): () => void;
  /**
   * Settles once nothing is in flight and nothing was released for `ms`, counted from the call at
   * the earliest. It keeps no process alive.
   */
  quiet(ms: number): Promise<void>;
}

/** `onIdle` runs once per idle period: `idleMs` after the last release with nothing in flight. */
export function createServiceIdleV1(input: {
  readonly idleMs: number;
  readonly onIdle: () => void;
}): ServiceIdleV1 {
  let running = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let releasedAtMs = -Infinity;
  /** `quiet` checks that found work in flight; each runs again at the next full release. */
  const waiting = new Set<() => void>();
  return Object.freeze({
    quiet(ms: number) {
      const calledAtMs = performance.now();
      return new Promise<void>((resolve) => {
        const check = (): void => {
          if (running > 0) {
            waiting.add(check);
            return;
          }
          const remaining = Math.max(releasedAtMs, calledAtMs) + ms - performance.now();
          if (remaining <= 0) {
            resolve();
            return;
          }
          (setTimeout(check, remaining) as { unref?: () => void }).unref?.();
        };
        check();
      });
    },
    busy() {
      running += 1;
      clearTimeout(timer);
      timer = undefined;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        running -= 1;
        if (running > 0) return;
        releasedAtMs = performance.now();
        for (const check of [...waiting]) {
          waiting.delete(check);
          check();
        }
        timer = setTimeout(() => {
          timer = undefined;
          input.onIdle();
        }, input.idleMs);
        // An idle service must not keep the process alive.
        (timer as { unref?: () => void }).unref?.();
      };
    },
  });
}

interface NodeFfiV1 {
  dlopen(
    path: string,
    definitions: Record<string, { arguments: readonly string[]; return: string }>,
  ): { functions: Record<string, (...args: readonly unknown[]) => unknown> };
}

let mallocTrim: (() => void) | null | undefined;

/**
 * glibc's `malloc_trim(0)` through Node's FFI. `capServiceMallocArenas` (`@karst/cli`) and the
 * source launcher start the service with `--experimental-ffi` on a Node that has it (`NODE_OPTIONS`
 * works too). Before Node 26.13 `node:ffi` loads only with that flag; from 26.13 it loads by
 * default and `--no-experimental-ffi` turns it off. Elsewhere (another platform or libc, an older
 * Node, the browser runtime, a process with FFI off) this is null, the idle hook does nothing, and
 * a measurement harness sees one `service.malloc-trim-unavailable` mark.
 */
function loadMallocTrim(): (() => void) | null {
  if (typeof process === "undefined" || process.platform !== "linux") return null;
  // Loading `node:ffi` emits a one-time ExperimentalWarning; only that warning is dropped.
  const emitWarning = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const message = typeof warning === "string" ? warning : warning.message;
    if (message.startsWith("FFI is an experimental feature")) return;
    Reflect.apply(emitWarning, process, [warning, ...rest]);
  }) as typeof process.emitWarning;
  try {
    const ffi = process.getBuiltinModule("node:ffi") as NodeFfiV1 | undefined;
    const trim = ffi?.dlopen("libc.so.6", {
      malloc_trim: { arguments: ["uint64"], return: "int32" },
    }).functions.malloc_trim;
    return trim === undefined ? null : () => void trim(0n);
  } catch {
    return null;
  } finally {
    process.emitWarning = emitWarning;
  }
}

/** Return free malloc memory of every arena to the system, where the platform allows it. */
export function trimFreeMalloc(): void {
  if (mallocTrim === undefined) {
    mallocTrim = loadMallocTrim();
    if (mallocTrim === null) workMark("service.malloc-trim-unavailable");
  }
  if (mallocTrim === null) return;
  const startedMs = performance.now();
  try {
    mallocTrim();
  } catch {
    // An FFI signature this Node no longer accepts: stop trying.
    mallocTrim = null;
    return;
  }
  workMark("service.malloc-trim", { ms: +(performance.now() - startedMs).toFixed(2) });
}

/** The process's idle hook: one per process, shared by every service it hosts. */
export const serviceIdle: ServiceIdleV1 = createServiceIdleV1({
  idleMs: SERVICE_IDLE_MS,
  onIdle: trimFreeMalloc,
});
