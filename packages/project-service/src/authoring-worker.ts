/**
 * The authoring Worker of `worker` boundary mode: the native
 * service's start runs here (`startNativeProjectService` with `servingEnd`), so this thread takes the
 * mutation lease and opens history, the dependency state, the authorities, the agent server
 * (`agent.sock`, which tool calls reach directly) and every host child (G6). Its runtime connects
 * to serving, which the main thread composed before this Worker started (`serving-thread.ts`).
 * Its input is `workerData`; its two ports arrive as the main thread's first message, which this
 * thread awaits before it opens either channel.
 *
 * The service port answers the main thread's `start`, `status`, `swapInstalledLibraries` and
 * `close`, takes `startReported`, and carries this thread's activity as events, from before the
 * start, so startup and recovery events reach the caller's bus.
 */
import { parentPort, workerData } from "node:worker_threads";

import { createProjectActivityBus, type ProjectActivityEventV1 } from "./activity.js";
import { createBoundaryChannel } from "./boundary-channel.js";
import { errorDetail } from "@karst/authoring-surface/project-diagnostic";
import type { InstalledLibrarySwapInputV1 } from "./library-swap.js";
import { startNativeProjectService } from "./native-project-service.js";
import type {
  AuthoringWorkerDataV1,
  AuthoringWorkerPortsV1,
  AuthoringWorkerStartedV1,
} from "./serving-thread.js";

const data = workerData as AuthoringWorkerDataV1;
const { boundaryPort, servicePort } = await new Promise<AuthoringWorkerPortsV1>((resolve) =>
  parentPort!.once("message", resolve),
);
const activity = createProjectActivityBus();
let reported!: () => void;
const startReported = new Promise<void>((resolve) => {
  reported = resolve;
});
const channel = createBoundaryChannel(servicePort, {
  requests: {
    start: {
      handle: async (): Promise<AuthoringWorkerStartedV1> => {
        const {
          project,
          mutationSocketPath,
          controlSocketPath,
          agentSocketPath,
          browserUrl,
          auth,
        } = await started;
        return {
          project,
          mutationSocketPath,
          controlSocketPath,
          agentSocketPath,
          browserUrl,
          ...(auth === undefined ? {} : { auth }),
        };
      },
    },
    status: { handle: async () => (await started).status() },
    swapInstalledLibraries: {
      handle: async (_member, swap) =>
        (await started).swapInstalledLibraries(swap as InstalledLibrarySwapInputV1),
    },
    close: { handle: async () => (await started).close() },
  },
  posts: { startReported: { ordered: true, handle: () => reported() } },
  onError: (error) =>
    activity.emit({
      kind: "note",
      component: "authoring-worker",
      level: "error",
      message: errorDetail(error),
    }),
});
activity.subscribe((event: ProjectActivityEventV1) => {
  try {
    channel.event(event);
  } catch (error) {
    // Not silent: the event's absence is reported in its place.
    channel.event({
      kind: "note",
      component: "authoring-worker",
      level: "error",
      message: `a ${event.kind} activity event could not cross: ${errorDetail(error)}`,
    });
  }
});
const started = startNativeProjectService(
  data.project,
  { ...data.input, activity, startReported },
  { ...data.dependencies, servingEnd: { port: boundaryPort, serving: data.serving } },
);
// A failed start answers the main thread's `start`, which then ends this Worker.
started.catch(() => undefined);
