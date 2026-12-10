import { isIPv4 } from "node:net";
import { join } from "node:path";
import {
  createProjectActivityBus,
  PROJECT_ACTIVITY_LOG_RELATIVE_PATH,
} from "@karst/project-service/activity";
import type { ProjectMutationLease } from "@karst/project-service/mutation-lease";
import {
  assertProjectPathSupported,
  locateProjectRoot,
  validateProjectRoot,
  type ValidatedProjectRoot,
} from "@karst/project-service/project-root";
import {
  projectResetDatabaseUnsupported,
  type ProjectLifecycleAction,
} from "@karst/project-service/diagnostics";
import type {
  ProjectLifecycleSupervisorV1,
  RunningNodeProjectService,
} from "@karst/project-service/node-project-service";
import {
  activityLogMarker,
  createActivityOutput,
  durationToString,
  renderStartupFacts,
  summarizeProjectStatus,
  type ActivityOutput,
} from "./dev-output.js";
import {
  nodeProjectCommandDependencies,
  reportProjectError,
  type ProjectCommandDependencies,
  type ProjectCommandIo,
  type ShutdownWait,
} from "./command-common.js";
import {
  acquireResetLease,
  readStarterRecord,
  requireNoPendingReset,
  requirePendingReset,
  resetProject,
  resolveResetAuth,
} from "./project-reset.js";

export const START_USAGE = "usage: karst start [--port <port>] [--host <ipv4-address>] [--reset]";

interface StartArgs {
  readonly input: { readonly browserPort?: number; readonly browserHost?: string };
  /** Reset the project to its recorded starter before the service starts (KST_RESET_INCOMPLETE's repair). */
  readonly reset: boolean;
}

function parseStartArgs(args: readonly string[]): StartArgs | undefined {
  let browserPort: number | undefined;
  let browserHost: string | undefined;
  let reset = false;
  for (let index = 0; index < args.length; index += 2) {
    if (args[index] === "--reset" && !reset) {
      reset = true;
      index -= 1;
      continue;
    }
    const value = args[index + 1];
    if (value === undefined) return undefined;
    if (
      args[index] === "--port" &&
      browserPort === undefined &&
      /^-?(?:0|[1-9][0-9]*)$/u.test(value)
    ) {
      browserPort = Number(value);
    } else if (args[index] === "--host" && browserHost === undefined && isIPv4(value)) {
      browserHost = value;
    } else {
      return undefined;
    }
  }
  return Object.freeze({
    input: Object.freeze({
      ...(browserPort === undefined ? {} : { browserPort }),
      ...(browserHost === undefined ? {} : { browserHost }),
    }),
    reset,
  });
}

/**
 * `karst start`: start the service and keep it until shutdown. Helm's Restart and Reset
 * (`docs/specs/helm.md#history-ai-settings-structure-programs`,
 * `docs/specs/project.md#service-lifecycle`) close it and start it again in this process, with the
 * same port and host, so the open page's URL keeps working; the activity bus, terminal output and
 * log continue across starts. A start that fails ends the command as the first start's failure does.
 */
export async function runStartCli(
  args: readonly string[],
  dependencies = nodeProjectCommandDependencies(),
): Promise<number> {
  const parsed = parseStartArgs(args);
  if (parsed === undefined) {
    dependencies.io.error(START_USAGE);
    return 2;
  }
  const { input } = parsed;
  try {
    const { root } = await locateProjectRoot(dependencies.cwd, dependencies.projectFs);
    assertProjectPathSupported(root, dependencies.platform);
    // A reset that stopped part-way leaves a part-deleted tree; only `--reset` finishes it
    // (KST_RESET_INCOMPLETE), and it finishes nothing else (KST_NO_RESET_PENDING).
    if (parsed.reset) {
      await requirePendingReset(root);
      await readStarterRecord(root);
      // KST_RESET_AUTH_CONFIGURATION_UNREADABLE before the log is opened or the lease taken, so a refusal changes nothing.
      await resolveResetAuth(root);
    } else await requireNoPendingReset(root);
    // Refused before the log is opened, so a refused start creates no `.karst`. Reset rewrites the
    // file, so it is read after the reset.
    let project: ValidatedProjectRoot | undefined = parsed.reset
      ? undefined
      : await validateProjectRoot(dependencies.cwd, dependencies.projectFs);
    const shutdown = dependencies.waitForShutdown();
    const environment = dependencies.activityOutput ?? {};
    const now = environment.now ?? Date.now;
    let running: RunningNodeProjectService | undefined;
    /** Taken as the service closed for a Helm reset, so no other start can come between. */
    let resetLease: ProjectMutationLease | undefined;
    let output: ActivityOutput | undefined;
    let unsubscribe: (() => void) | undefined;
    try {
      // The bus is created here and passed in, so startup and recovery events are not missed.
      const activity = createProjectActivityBus();
      output = createActivityOutput({
        out: dependencies.io.out,
        logPath: join(root, PROJECT_ACTIVITY_LOG_RELATIVE_PATH),
        logMarker: activityLogMarker(),
        report: activity.emit,
        environment,
      });
      const sink = output;
      unsubscribe = activity.subscribe((event) => sink.receive(event));
      let next: ProjectLifecycleAction | "start" = parsed.reset ? "reset" : "start";
      for (;;) {
        const startedAtMs = now();
        if (next === "reset") {
          const lease = resetLease;
          resetLease = undefined;
          const reset = await resetProject(root, lease);
          // Logged only: the terminal prints `service: resetting` and the startup block.
          activity.emit({
            kind: "note",
            component: "project",
            level: "info",
            message: `reset to starter ${reset.starter}`,
            detail: { deleted: reset.deleted },
          });
        }
        // Read again on every later start: a restart applies the file as it is now.
        project ??= await validateProjectRoot(dependencies.cwd, dependencies.projectFs);
        const started = project;
        // Activity during a start waits until its block printed, so the block stays contiguous.
        output.hold();
        let requested: (action: ProjectLifecycleAction) => void = () => undefined;
        /** Set once the service asked for a restart or reset; read before the block prints. */
        let asked = false;
        const lifecycleRequest = new Promise<ProjectLifecycleAction>((resolve) => {
          requested = (action) => {
            asked = true;
            resolve(action);
          };
        });
        const lifecycle: ProjectLifecycleSupervisorV1 = Object.freeze({
          requireReset: async () => {
            await readStarterRecord(root);
            await resolveResetAuth(root);
            // Reset deletes only a database stored in the project folder (KST_RESET_MANAGED_DATABASE).
            const kind = started.configuration.data.database.kind;
            if (kind !== "pglite" && kind !== "sqlite") {
              throw projectResetDatabaseUnsupported(kind);
            }
          },
          request: (action: ProjectLifecycleAction) => requested(action),
        });
        let reported!: () => void;
        const startReported = new Promise<void>((resolve) => {
          reported = resolve;
        });
        running = await dependencies.startProjectService(project, {
          ...input,
          activity,
          lifecycle,
          writeTerminal: dependencies.io.out,
          startReported,
        });
        project = undefined;
        // A death of the authoring Worker after its start answered asks for a restart and fails
        // this read: the start then prints no block and takes the request below.
        const status = await running.status().catch((error: unknown) => {
          if (!asked) throw error;
          return undefined;
        });
        if (status !== undefined) {
          const facts = summarizeProjectStatus(status);
          dependencies.io.out("service: running");
          dependencies.io.out(`browser: ${running.browserUrl}`);
          if (running.auth !== undefined) {
            if (running.auth.adminLink !== null) {
              dependencies.io.out(`admin link: ${running.auth.adminLink}`);
            }
            for (const line of running.auth.statement) dependencies.io.out(line);
          }
          for (const line of renderStartupFacts(facts)) dependencies.io.out(line);
          dependencies.io.out("details: karst inspect");
          dependencies.io.out(`log: ${PROJECT_ACTIVITY_LOG_RELATIVE_PATH}`);
          dependencies.io.out(`Ready in ${durationToString(now() - startedAtMs)}`);
          // Harnesses wait for this line as the readiness marker; keep it last in the startup block.
          dependencies.io.out(`control: ${running.controlSocketPath}`);
        }
        // Events observed while the block printed are held back, so the block stays contiguous.
        output.release();
        // The service's warm list waits for the block.
        reported();
        const action = await Promise.race([shutdown.wait.then(() => undefined), lifecycleRequest]);
        if (action === undefined) break;
        // The closing service's own activity prints after this line, before the next block.
        dependencies.io.out(`service: ${action === "restart" ? "restarting" : "resetting"}`);
        activity.emit({
          kind: "note",
          component: "project",
          level: "info",
          message: `${action} requested`,
        });
        const closing = running;
        running = undefined;
        await closing.close();
        if (action === "reset") resetLease = await acquireResetLease(root);
        next = action;
      }
    } finally {
      shutdown.cancel();
      try {
        await resetLease?.close();
        await running?.close();
      } finally {
        output?.release();
        // Stop before unsubscribing: a failed final append reports its note back through the bus.
        await output?.stop();
        unsubscribe?.();
      }
    }
    return 0;
  } catch (error) {
    const code = reportProjectError(error, dependencies, "host");
    // A failed start or close may have kept the mutation lease: its listeners hold the event loop
    // open, and process exit is the lease's final release.
    dependencies.exitFailedStart?.(code);
    return code;
  }
}

export { nodeProjectCommandDependencies } from "./command-common.js";
export type { ProjectCommandDependencies, ProjectCommandIo, ShutdownWait };
