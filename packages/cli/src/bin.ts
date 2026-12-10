#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { channel } from "node:diagnostics_channel";
import { fileURLToPath } from "node:url";
import type { CreateDependencyOverrides } from "./create.js";
import { enableReleaseCompileCache } from "./release-compile-cache-dir.js";

const EJECT_USAGE =
  "usage: karst eject <outDir> [--name <app-name>] [--revision <id> --record <id>] [--native [--karst-compatible] [--database sqlite|postgres]] [--composition base|attachments]";
const REPLAY_USAGE =
  "usage: karst replay accepted <projectId> (--request <requestId> | --session <session> --epoch <epoch> --sequence <seq> --head-project <npr2-id> --revision <id> --record <id>)";
const PROJECT_USAGE =
  "usage: karst types\n" +
  "usage: karst create [project-directory] [--example <name>] [--use-pnpm | --use-npm] [--no-native-filesystem]\n" +
  "usage: karst create [project-directory] --from-backup <backup.zip>\n" +
  "usage: karst upgrade [project-directory]\nusage: karst start [--port <port>] [--host <ipv4-address>] [--reset]\nusage: karst inspect\nusage: karst history <operation> [options]\nusage: karst view revision|milestone|latest [options]\nusage: karst restore revision|milestone|view [options]\nusage: karst reprint [<module-path>...]\nusage: karst db cleanup [<plan-id>]\nusage: karst confirm <operation-id>\nusage: karst agent [--harness <pi|claude>] [--model <id>] [--thinking <level>] [--continue | --resume] [<prompt>...]";
const USAGE = `${PROJECT_USAGE}\n${EJECT_USAGE}\n${REPLAY_USAGE}`;

function projectFailureText(error: unknown): string | undefined {
  if (
    typeof error !== "object" ||
    error === null ||
    !("message" in error) ||
    typeof error.message !== "string" ||
    !("fault" in error) ||
    (error.fault !== "user" && error.fault !== "system") ||
    !("repair" in error) ||
    typeof error.repair !== "object" ||
    error.repair === null ||
    !("id" in error.repair) ||
    typeof error.repair.id !== "string" ||
    !("params" in error.repair)
  )
    return undefined;
  return (
    `${error.message} [fault=${error.fault} repair=${error.repair.id} ` +
    `params=${JSON.stringify(error.repair.params)}]`
  );
}

/**
 * Whether `error` is the browser runtime's `process.exit` unwind (`ProcessExit`, browser-runtime
 * `src/node/guest/exit.ts`): there `process.exit` throws to stop the caller while the exit is
 * reported, so a failed `start`'s `exitFailedStart` rejects `runCli` with it. Node never throws it.
 */
function isExitUnwind(error: unknown): boolean {
  return error instanceof Error && error.name === "ProcessExit";
}

/**
 * The backstop's line for a rejected command; undefined for an exit already under way, whose
 * command printed its own report: the service process's final stderr line is the page's diagnostic
 * (`lastCodedStderrCode`, browser-runtime `web/exit-diagnostic.js`), so no line may follow it.
 */
export function renderBinFailure(command: string | undefined, error: unknown): string | undefined {
  if (isExitUnwind(error)) return undefined;
  if (
    command !== "start" &&
    command !== "inspect" &&
    command !== "history" &&
    command !== "view" &&
    command !== "restore" &&
    command !== "reprint" &&
    command !== "confirm" &&
    command !== "agent" &&
    command !== "db"
  ) {
    return `karst ${command ?? "command"}: ${error instanceof Error ? error.message : String(error)}`;
  }
  const existing = projectFailureText(error);
  if (existing !== undefined) return existing;
  const detail = error instanceof Error ? error.message : String(error);
  return (
    `KST_PROJECT_HOST_OPERATION_FAILED: project foundation failed at the bin boundary: ${detail} ` +
    `[fault=system repair=report-system-fault ` +
    `params={"component":"project-foundation","reason":"uncoded-failure"}]`
  );
}

export interface CliRuntime {
  readonly create?: CreateDependencyOverrides;
  readonly upgrade?: import("./upgrade.js").UpgradeDependencies;
  readonly eject?: import("./eject-command.js").EjectCommandDependencies;
  readonly createFromBackup?: import("./create-from-backup.js").CreateFromBackupDependencies;
  readonly acceptedReplay?: import("./accepted-history-replay.js").AcceptedHistoryReplayCliDependencies;
  readonly project?: import("./project/commands.js").ProjectCommandDependencies;
  readonly agent?: import("./project/agent-command.js").AgentCommandDependencies;
}

export function isDirectBinInvocation(
  argvEntry: string | undefined,
  modulePath: string = fileURLToPath(import.meta.url),
): boolean {
  if (argvEntry === undefined) return false;
  try {
    return realpathSync(argvEntry) === realpathSync(modulePath);
  } catch {
    return false;
  }
}

export async function runCli(argv: string[], runtime: CliRuntime = {}): Promise<number> {
  const [command, ...rest] = argv;
  if (command === "types") {
    const { runTypesCli } = await import("./project/types-command.js");
    return runTypesCli(rest);
  }
  if (command === "upgrade") {
    const { runUpgradeCli } = await import("./upgrade.js");
    return runUpgradeCli(rest, runtime.upgrade);
  }
  if (command === "create") {
    // Imported only for a backup: plain create loads no project-service runtime.
    if (rest.includes("--from-backup")) {
      const { runCreateFromBackupCli } = await import("./create-from-backup.js");
      return runCreateFromBackupCli(rest, runtime.createFromBackup);
    }
    const { runCreateCli } = await import("./create.js");
    return runCreateCli(rest, runtime.create);
  }
  if (command === "replay") {
    if (rest[0] !== "accepted") {
      console.error(REPLAY_USAGE);
      return 2;
    }
    const { runAcceptedHistoryReplayCli } = await import("./accepted-history-replay.js");
    return runAcceptedHistoryReplayCli(rest.slice(1), runtime.acceptedReplay);
  }
  if (command === "eject") {
    const { runEjectCli } = await import("./eject-command.js");
    return runEjectCli(rest, runtime.eject);
  }
  if (command === "start") {
    const { runStartCli } = await import("./project/commands.js");
    const measurements = channel("karst.installed.measurement.v1");
    if (process.env.KARST_RUNTIME_PROFILE === "browser-runtime" && measurements.hasSubscribers) {
      measurements.publish(
        Object.freeze({
          kind: "commands-import-complete",
          revision: 1,
          observedAtNs: process.hrtime.bigint().toString(),
          publisherProcessId: process.pid,
        }),
      );
    }
    return runStartCli(rest, runtime.project);
  }
  if (command === "inspect") {
    const { runInspectCli } = await import("./project/inspect-command.js");
    return runInspectCli(rest, runtime.project);
  }
  if (command === "history" || command === "view" || command === "restore") {
    const { runHistoryCli } = await import("./project/history-command.js");
    return runHistoryCli(command, rest, runtime.project);
  }
  if (command === "reprint") {
    const { runReprintCli } = await import("./project/reprint-command.js");
    return runReprintCli(rest, runtime.project);
  }
  if (command === "confirm") {
    const { runConfirmCli } = await import("./project/confirm-command.js");
    return runConfirmCli(rest, runtime.project);
  }
  if (command === "db") {
    const { runDatabaseCleanupCli } = await import("./project/database-cleanup-command.js");
    return runDatabaseCleanupCli(rest);
  }
  if (command === "agent") {
    const { runAgentCli } = await import("./project/agent-command.js");
    return runAgentCli(rest, runtime.agent);
  }
  console.error(USAGE);
  return 2;
}

/**
 * `start` and `agent` host the project service in this process. glibc gives each thread its own
 * malloc arena and keeps what is freed in it: a 32-page service kept 375 MiB of freed memory
 * resident with the default arenas and 105 MiB with two, at the same edit latency. glibc reads the
 * limit at process start, so the process replaces itself once with it set. A set value is kept,
 * and a process with an IPC channel is not replaced. The replacement also gets `--experimental-ffi`
 * where Node has it: the service calls `malloc_trim` through it once idle (`service-idle.ts`).
 */
export function capServiceMallocArenas(
  argv: readonly string[],
  current: Pick<NodeJS.Process, "platform" | "env" | "channel" | "execve"> = process,
): void {
  // A re-executed process would lose a parent's IPC channel.
  if (
    current.platform !== "linux" ||
    current.execve === undefined ||
    current.env.MALLOC_ARENA_MAX !== undefined ||
    current.channel !== undefined
  )
    return;
  if (argv[0] !== "start" && argv[0] !== "agent") return;
  current.execve(
    process.execPath,
    [process.execPath, ...process.execArgv, ...serviceFfiFlag(), ...process.argv.slice(1)],
    { ...current.env, MALLOC_ARENA_MAX: "2" },
  );
}

/** `--experimental-ffi` when this Node has it and it is not already set. */
function serviceFfiFlag(): readonly string[] {
  return process.allowedNodeEnvironmentFlags.has("--experimental-ffi") &&
    !process.execArgv.includes("--experimental-ffi")
    ? ["--experimental-ffi"]
    : [];
}

// bin shim — release assembly bundles this entry into the public executable.
if (isDirectBinInvocation(process.argv[1])) {
  capServiceMallocArenas(process.argv.slice(2));
  enableReleaseCompileCache();
  runCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      // Backstop: no pipeline stage may escape as an unhandled rejection.
      const failure = renderBinFailure(process.argv[2], err);
      if (failure !== undefined) console.error(failure);
      process.exitCode = 1;
    },
  );
}
