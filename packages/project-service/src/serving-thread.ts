/**
 * The main thread of `worker` boundary mode: serving here, the authoring runtime in a Worker
 * (`authoring-worker.ts`), a Node Worker natively and a guest thread under the browser runtime
 * profile.
 *
 * Serving is composed first, on its end of the boundary channel, so it holds every event authoring
 * posts once the Worker's runtime connects. The Worker then starts with its input as data
 * (`workerData`, structured-cloned): the project, the invocation's data, the Worker-bound
 * dependencies and serving's exposed members. Its two ports follow as the first message on the
 * Worker, transferred by `postMessage` right after construction; the Worker waits for it before it
 * opens a channel. The browser runtime's guest `Worker` transfers only that way, so both hosts start
 * alike. The boundary port carries the B5 protocol; the service port carries the Worker's start,
 * status, library swap and close as requests, its activity as events, and `startReported` as a
 * post. Authoring holds the lease,
 * history, dependencies and authorities (G6); serving holds `karst start`'s supervisor, the
 * terminal, Helm's launch and the caller's activity bus.
 *
 * Close: Helm and the control channel close first, authoring closes, the listener last (the
 * runtime's one order, carried by the channel), then the Worker is terminated; `close()` settles
 * only once it exited. A close that does not answer within 30 s terminates the Worker, closes
 * serving here and rejects (KST_RUNTIME_OPERATION_FAILED). A close that answers a failure leaves the Worker running, so
 * what it kept (the lease when history did not close) stays held until the process exits, as in
 * `direct` mode; a Worker that dies during the close rejects it with its failure.
 *
 * Worker failure (B7, plan §5): a Worker that fails (an uncaught error, `ERR_WORKER_OUT_OF_MEMORY`)
 * or exits unasked is reported as KST_RUNTIME_OPERATION_FAILED `authoring-worker` on the activity bus (standard error
 * without one) and every request pending on either channel rejects (R10). Serving keeps the
 * release it serves under a KST_AUTHORING_STOPPED or KST_AUTHORING_STOPPED_NOT_RESTARTED hold (`authoring-proxy.ts`). The supervisor (`karst start`)
 * is asked to restart the whole service (G4, G16): its close and fresh start recover the lease,
 * history and host children as after a process death. A second death of a project's Worker in
 * this process within 60 s is not restarted (the crash-loop guard), nor is one without a
 * supervisor; serving then stays held until the operator restarts it. When serving's end of the
 * boundary channel fails on its own outside the close order, serving terminates the Worker and the
 * death takes this path: a port's `close` reaches the other end natively, but Chrome fires none, so
 * a one-sided failure would otherwise leave authoring running unheard.
 */
import { getHeapStatistics } from "node:v8";
import { MessageChannel, Worker, type MessagePort, type ResourceLimits } from "node:worker_threads";
import { pathToFileURL } from "node:url";
import {
  readValidatedBrowserRuntimeProfile,
  type BrowserRuntimeProfile,
} from "@karst/os/browser-profile";

import type { ProjectActivityEventV1 } from "./activity.js";
import { openServingEndV1, type ServingDescriptionV1 } from "./authoring-proxy.js";
import { createBoundaryChannel, type BoundaryChannelV1 } from "./boundary-channel.js";
import { composeServing, type ServingInputV1 } from "./compose-serving.js";
import type { ProjectControlStatus } from "./control-protocol.js";
import { errorDetail } from "@karst/authoring-surface/project-diagnostic";
import {
  authoringOutcomeUnknown,
  authoringUnavailable,
  type AuthoringUnavailableReason,
  isBoundaryChannelFailure,
  projectRuntimeFailed,
} from "./diagnostics.js";
import type { InstalledLibrarySwapInputV1, InstalledLibrarySwapResultV1 } from "./library-swap.js";
import type {
  NodeProjectServiceDependencies,
  RunningNodeProjectService,
  StartNodeProjectServiceInput,
} from "./native-project-service.js";
import { serviceProfileInputs } from "./service-profile-inputs.js";
import type { ValidatedProjectRoot } from "./project-root.js";

/**
 * The authoring Worker's young generation, `KARST_AUTHORING_YOUNG_GENERATION_MB` when set. V8
 * (64-bit) splits `maxYoungGenerationSizeMb` into three equal parts: the two semi-spaces the
 * scavenger copies between and an equal budget for new large objects. 192 MB is 64 MB semi-spaces,
 * of which the Worker commits the two (128 MB), twice V8's 96 MB default. V8 rounds a semi-space up
 * to a power of two, so only three times a power of two is applied as given: a Worker given 100
 * gets 192, and the sum below would no longer be its ceiling.
 */
export const AUTHORING_WORKER_YOUNG_GENERATION_MB = 192;
const AUTHORING_WORKER_YOUNG_GENERATION_SIZES_MB = [24, 48, 96, 192, 384, 768] as const;

/**
 * The authoring Worker's V8 limits, set explicitly so running out of heap is the Worker's `error`
 * event (`ERR_WORKER_OUT_OF_MEMORY`), not the end of the process with serving. Its heap ceiling is
 * this thread's (`heap_size_limit`, which follows `--max-old-space-size` and V8's memory-based
 * default): the young generation, 192 MB by default, and the rest old generation, 4,000 MB under
 * V8's 64-bit default ceiling of 4,192. A long session then fails no sooner than in `direct`
 * mode (authoring grows 17-25 MiB per CRUD edit). The stack is 4 MB, Node's Worker default; the
 * code range keeps V8's. A young generation V8 would round, or one that leaves no old generation,
 * refuses with KST_RUNTIME_OPERATION_FAILED `authoring-worker`.
 */
export function authoringWorkerResourceLimits(
  value: string | undefined = process.env.KARST_AUTHORING_YOUNG_GENERATION_MB,
): ResourceLimits {
  const youngMb =
    value === undefined || value === ""
      ? AUTHORING_WORKER_YOUNG_GENERATION_MB
      : /^\d{1,4}$/u.test(value)
        ? Number(value)
        : Number.NaN;
  const heapMb = Math.floor(getHeapStatistics().heap_size_limit / 2 ** 20);
  if (!(AUTHORING_WORKER_YOUNG_GENERATION_SIZES_MB as readonly number[]).includes(youngMb))
    throw projectRuntimeFailed(
      "authoring-worker",
      `KARST_AUTHORING_YOUNG_GENERATION_MB is ${JSON.stringify(value!.slice(0, 64))}; it must be one of ${AUTHORING_WORKER_YOUNG_GENERATION_SIZES_MB.join(", ")} (three semi-spaces of a power of two MB)`,
    );
  if (youngMb >= heapMb)
    throw projectRuntimeFailed(
      "authoring-worker",
      `KARST_AUTHORING_YOUNG_GENERATION_MB ${youngMb} leaves no old generation under this thread's ${heapMb} MB heap ceiling`,
    );
  return Object.freeze({
    maxYoungGenerationSizeMb: youngMb,
    maxOldGenerationSizeMb: heapMb - youngMb,
    stackSizeMb: 4,
  });
}

/** Two Worker deaths of one project within this window stop the restarts (G4's crash-loop guard). */
export const AUTHORING_WORKER_CRASH_LOOP_MS = 60_000;

/** How long `close()` waits for the Worker's close before it terminates the Worker (M2). */
const AUTHORING_WORKER_CLOSE_DEADLINE_MS = 30_000;

/**
 * Worker deaths by project root, kept across the starts of this process (`karst start` restarts in
 * it), so a restarted Worker's death counts with the one that restarted it.
 */
const workerDeaths = new Map<string, number[]>();

/** The authoring Worker's name, which Node also gives its OS thread (at most 15 bytes on Linux). */
export const AUTHORING_WORKER_THREAD_NAME = "karst-authoring";

/** Records a death of `root`'s Worker now; true when it is the second within the window. */
function crashLoop(root: string, now = Date.now()): boolean {
  const recent = (workerDeaths.get(root) ?? []).filter(
    (at) => now - at < AUTHORING_WORKER_CRASH_LOOP_MS,
  );
  recent.push(now);
  workerDeaths.set(root, recent);
  return recent.length >= 2;
}

/** The dependencies that stay on this thread: Helm's launch is serving's. */
type MainThreadDependencyKey = "helmLaunch" | "boundaryMode" | "servingEnd";

/** The Worker-bound dependencies, data only. */
export type AuthoringWorkerDependenciesV1 = Omit<
  NodeProjectServiceDependencies,
  MainThreadDependencyKey
>;

/** `workerData`: data only. */
export interface AuthoringWorkerDataV1 {
  readonly project: ValidatedProjectRoot;
  readonly input: Pick<StartNodeProjectServiceInput, "browserPort" | "browserHost">;
  readonly dependencies: AuthoringWorkerDependenciesV1;
  readonly serving: ServingDescriptionV1;
}

/** The Worker's first message, both ports transferred. */
export interface AuthoringWorkerPortsV1 {
  readonly boundaryPort: MessagePort;
  readonly servicePort: MessagePort;
}

/** The Worker's answer to `start`. */
export type AuthoringWorkerStartedV1 = Pick<
  RunningNodeProjectService,
  "project" | "mutationSocketPath" | "controlSocketPath" | "agentSocketPath" | "browserUrl" | "auth"
>;

/**
 * The fields of `value` a structured clone would not carry faithfully: functions, and objects that
 * are not plain (a clone drops their prototype). Byte views, arrays, Maps and Sets are data.
 */
function nonDataPaths(value: unknown, path: string): string[] {
  if (typeof value === "function") return [path];
  if (value === null || typeof value !== "object" || ArrayBuffer.isView(value)) return [];
  if (value instanceof Map || value instanceof Set) return [];
  const prototype = Object.getPrototypeOf(value) as unknown;
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return [path];
  return Object.entries(value).flatMap(([key, field]) =>
    nonDataPaths(field, path === "" ? key : `${path}.${key}`),
  );
}

/** Source-tree execution loads the Worker's TypeScript through tsx; a release starts its bundle. */
function authoringWorkerLaunch(entryPath: string | undefined): {
  readonly url: URL;
  readonly execArgv?: string[];
} {
  const fromTypeScript = import.meta.url.endsWith(".ts");
  const url =
    entryPath === undefined
      ? new URL(fromTypeScript ? "./authoring-worker.ts" : "./authoring-worker.js", import.meta.url)
      : pathToFileURL(entryPath);
  if (!fromTypeScript || process.execArgv.some((argument) => argument.includes("tsx")))
    return { url };
  return { url, execArgv: [...process.execArgv, "--import", import.meta.resolve("tsx")] };
}

/**
 * Serving's inputs: what `direct` gives serving under the same runtime profile
 * (`serviceProfileInputs`, which `openNodeProjectService` also reads), and the invocation's.
 */
export function servingThreadInputs(
  project: ValidatedProjectRoot,
  input: StartNodeProjectServiceInput,
  dependencies: NodeProjectServiceDependencies,
  browserProfile: BrowserRuntimeProfile | undefined,
): Pick<ServingInputV1, "dependencies" | "environmentPath"> {
  const { composition, environmentPath, ...origins } = serviceProfileInputs(
    project,
    dependencies,
    browserProfile,
  );
  const { helmLaunch, localProcessReadinessTimeoutMs: readiness } = dependencies;
  return {
    dependencies: {
      agentCompositionMaterial: composition.material,
      ...(browserProfile === undefined ? {} : { browserProfile, ...origins }),
      ...(input.browserPort === undefined ? {} : { browserPort: input.browserPort }),
      ...(input.browserHost === undefined ? {} : { browserHost: input.browserHost }),
      ...(helmLaunch === undefined ? {} : { helmLaunch }),
      ...(readiness === undefined ? {} : { localProcessReadinessTimeoutMs: readiness }),
      ...(input.lifecycle === undefined ? {} : { projectLifecycle: input.lifecycle }),
      ...(input.writeTerminal === undefined ? {} : { writeTerminal: input.writeTerminal }),
    },
    environmentPath,
  };
}

export async function startServingThread(
  project: ValidatedProjectRoot,
  input: StartNodeProjectServiceInput,
  dependencies: NodeProjectServiceDependencies,
): Promise<RunningNodeProjectService> {
  const browserProfile = readValidatedBrowserRuntimeProfile();
  // Before anything is opened, so a refused profile or limit leaves nothing behind. A guest thread
  // of the browser runtime takes no V8 limits, and `node:v8` refuses there.
  const resourceLimits = browserProfile === undefined ? authoringWorkerResourceLimits() : undefined;
  const servingInputs = servingThreadInputs(project, input, dependencies, browserProfile);
  const { helmLaunch: _launch, boundaryMode: _mode, servingEnd: _end, ...forWorker } = dependencies;
  const refused = nonDataPaths(forWorker, "");
  if (refused.length > 0)
    throw projectRuntimeFailed(
      "authoring-worker",
      `a Worker's input is data; these dependencies are not: ${refused.join(", ")}`,
    );
  const activity = input.activity;
  /** Activity the Worker forwarded: authoring's own reaches Helm's feed across the boundary. */
  const fromWorker = new WeakSet<ProjectActivityEventV1>();
  const report = (event: ProjectActivityEventV1): void => {
    if (activity !== undefined) activity.emit(event);
    else {
      if (event.kind === "note" && event.level === "error")
        process.stderr.write(`${event.message}\n`);
      if (!fromWorker.has(event)) servingEnd.announce(event);
    }
  };
  const note = (message: string): ProjectActivityEventV1 =>
    Object.freeze({ kind: "note", component: "authoring-worker", level: "error", message });

  /** Set once the Worker failed or exited unasked; requests then answer it. */
  let failure: Error | undefined;
  let closing = false;
  /** Set when this thread terminates the Worker: its exit is then asked. */
  let terminating = false;
  /** Set once the start answered: a later death asks the supervisor for a restart. */
  let running = false;

  const boundary = new MessageChannel();
  const service = new MessageChannel();
  const servingEnd = openServingEndV1(boundary.port2, (error) => {
    if (!running || closing || terminating || failure !== undefined) return;
    void (async () => {
      // A dying Worker's port closes before its `exit` (and an out-of-memory one before its
      // `error`): its own cause wins when it arrives within the bound.
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1_000).unref())]);
      if (closing || terminating || failure !== undefined) return;
      // Serving's end failed on its own: the Worker ends, and its exit reports this cause.
      failure = projectRuntimeFailed(
        "authoring-worker",
        `serving's end of the boundary channel failed: ${error.message}`,
      );
      void worker.terminate();
    })();
  });
  // This thread's own activity (its notes, the supervisor's) reaches Helm's feed too.
  const unsubscribe = activity?.subscribe((event) => {
    if (!fromWorker.has(event)) servingEnd.announce(event);
  });
  const serving = composeServing({
    project,
    ...servingInputs,
    authoring: servingEnd.authoring,
    // Read only by the Resources route, which serves after the Worker below exists.
    authoringThread: () => worker,
  });
  const workerData: AuthoringWorkerDataV1 = {
    project,
    input: {
      ...(input.browserPort === undefined ? {} : { browserPort: input.browserPort }),
      ...(input.browserHost === undefined ? {} : { browserHost: input.browserHost }),
    },
    dependencies: forWorker,
    serving: servingEnd.serve(serving),
  };
  const launch = authoringWorkerLaunch(dependencies.authoringWorkerEntryPath);
  const worker = new Worker(launch.url, {
    // Also the OS thread's name, so a process listing shows the authoring Worker.
    name: AUTHORING_WORKER_THREAD_NAME,
    workerData,
    ...(resourceLimits === undefined ? {} : { resourceLimits }),
    ...(launch.execArgv === undefined ? {} : { execArgv: launch.execArgv }),
  });
  // Queued until the Worker listens, in both hosts.
  const ports: AuthoringWorkerPortsV1 = {
    boundaryPort: boundary.port1,
    servicePort: service.port1,
  };
  worker.postMessage(ports, [boundary.port1, service.port1]);

  const exited = new Promise<void>((resolve) => {
    worker.once("exit", (code) => {
      if (!terminating) {
        failure ??= projectRuntimeFailed(
          "authoring-worker",
          `the authoring Worker exited with code ${String(code)}`,
        );
        report(note(failure.message));
        if (running && !closing) restartOrHold();
      }
      channel.fail("the authoring Worker exited");
      // Natively the Worker's ports closed with it; Chrome fires no port `close`, and serving's
      // listened end would keep this thread, so the process, from exiting.
      servingEnd.ended();
      resolve();
    });
  });
  /** Why authoring stopped, once a death while running was classified. */
  let stopReason: AuthoringUnavailableReason = "stopped";
  /** After a death while running: ask the supervisor to restart, unless the guard stops it. */
  const restartOrHold = (): void => {
    const reason =
      input.lifecycle === undefined
        ? "no-supervisor"
        : crashLoop(project.root)
          ? "crash-loop"
          : "restarting";
    stopReason = reason;
    servingEnd.stop(reason, failure!.message);
    report(
      note(
        authoringUnavailable(
          reason,
          reason === "restarting"
            ? "the service restarts"
            : "the service is not restarted; pages keep the last served release until it is",
        ).message,
      ),
    );
    if (reason === "restarting") input.lifecycle!.request("restart");
  };
  worker.on("error", (error) => {
    failure ??= projectRuntimeFailed(
      "authoring-worker",
      `the authoring Worker failed: ${errorDetail(error)}`,
    );
  });
  const channel: BoundaryChannelV1 = createBoundaryChannel(service.port2, {
    events: {
      ordered: true,
      handle: (value) => {
        const event = value as ProjectActivityEventV1;
        fromWorker.add(event);
        report(event);
      },
    },
    onError: (error) => report(note(errorDetail(error))),
  });
  /**
   * A Worker request; once the Worker failed, its failure. After the start, KST_AUTHORING_STOPPED/KST_AUTHORING_STOPPED_NOT_RESTARTED for a request
   * sent after the death or a read, KST_AUTHORING_OUTCOME_UNKNOWN for a `mutating` one the death interrupted.
   */
  const request = async (
    member: string,
    value: unknown = null,
    mutating = false,
  ): Promise<unknown> => {
    const sentAlive = failure === undefined;
    try {
      return await channel.request(member, "", value);
    } catch (error) {
      if (failure === undefined && !terminating && isBoundaryChannelFailure(error)) {
        // The port can close before the Worker's `exit` names why.
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1_000).unref())]);
      }
      if (failure === undefined) throw error;
      if (!running || closing) throw failure;
      throw mutating && sentAlive
        ? authoringOutcomeUnknown(member)
        : authoringUnavailable(stopReason, failure.message);
    }
  };
  /** Serving's own close steps, for a Worker that cannot run them; each skips what closed. */
  const closeServing = async (): Promise<void> => {
    await serving.closeHelm();
    await serving.closeControl();
    await serving.closeListener();
  };
  const terminate = async (): Promise<void> => {
    terminating = true;
    await worker.terminate();
    await exited;
  };
  const stop = async (): Promise<void> => {
    closing = true;
    await terminate();
    if (failure !== undefined) await closeServing();
  };

  let started: AuthoringWorkerStartedV1;
  try {
    started = (await request("start")) as AuthoringWorkerStartedV1;
  } catch (error) {
    await stop().catch(() => undefined);
    unsubscribe?.();
    throw error;
  }
  running = true;
  // The Worker defers warm work until this post, so a caller without the report posts it now.
  void (input.startReported ?? Promise.resolve()).then(() =>
    channel.post("startReported", "", null),
  );
  const closeDeadlineMs =
    dependencies.authoringWorkerCloseDeadlineMs ?? AUTHORING_WORKER_CLOSE_DEADLINE_MS;
  /** The Worker's close: `closed`, its failure, or `late` past the deadline. */
  const closeWorker = async (): Promise<"closed" | "late" | { readonly error: unknown }> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), closeDeadlineMs);
    });
    try {
      return await Promise.race([
        request("close").then(
          () => "closed" as const,
          (error: unknown) => ({ error }),
        ),
        late,
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  let closePromise: Promise<void> | undefined;
  return Object.freeze({
    ...started,
    status: async () => (await request("status")) as ProjectControlStatus,
    swapInstalledLibraries: async (swap: InstalledLibrarySwapInputV1) =>
      (await request("swapInstalledLibraries", swap, true)) as InstalledLibrarySwapResultV1,
    close: () =>
      (closePromise ??= (async () => {
        closing = true;
        // A Worker that died before the close was reported then; serving closes here.
        if (failure !== undefined) return stop();
        const closed = await closeWorker();
        if (closed === "closed") return terminate();
        if (closed === "late") {
          // A hung close: the thread ends as in a crash, its handles closed and its lease freed.
          await terminate();
          await closeServing();
          throw projectRuntimeFailed(
            "authoring-worker",
            `the authoring Worker did not close within ${String(closeDeadlineMs)} ms; it was terminated`,
          );
        }
        await closeServing();
        // It died during the close (its failure, KST_RUNTIME_OPERATION_FAILED), or its close failed: then the Worker
        // keeps running with what it kept, the lease included, until the process exits.
        throw failure ?? closed.error;
      })().finally(() => unsubscribe?.())),
  });
}
