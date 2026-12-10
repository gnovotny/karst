// Node adapters for a Pi or Claude launch, shared by `karst agent` and Helm's
// service-owned Pi session: the client process, owner-only configuration files in a per-launch
// directory under `.karst/tmp/agent`, that directory's removal, and Claude's `--help` probe.

import { spawn } from "node:child_process";
import { randomToken } from "@karst/crypto";
import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { PINNED_PI_VERSION } from "./agent-provider-capabilities.js";
import { ProviderCommandError } from "./agent-provider-command-error.js";
import type { ProviderCommand, ProviderConfigurationPort } from "./agent-provider-command.js";
import { errnoCode } from "@karst/authoring-surface/project-diagnostic";
import { controlPublicationFailed } from "./diagnostics.js";
import { InstalledDependencyDiagnosticError, readInstalledFile } from "./installed-input.js";
import {
  requireRealKarstDirectory,
  type LocatedProjectRoot,
  type ProjectRootFileSystem,
} from "./project-root.js";

/** Claude's CLI is not pinned: it is looked up on `PATH`, and its `--help` is probed before launch. */
export const CLAUDE_EXECUTABLE = "claude";

const PI_PACKAGE = "@earendil-works/pi-coding-agent";

/** The package's main entry, `dist/index.js` (its exports name no bundle path). */
function pinnedPiMain(): string {
  try {
    return import.meta.resolve(PI_PACKAGE);
  } catch (error) {
    if ((error as { code?: unknown }).code !== "ERR_MODULE_NOT_FOUND") throw error;
    throw new ProviderCommandError("client-missing", `${PI_PACKAGE} is not installed with Karst`);
  }
}

/**
 * The pinned Pi's command (its `bin.pi`, `dist/bundle/cli.js`, which enables Node's compile cache
 * and runs `cli-runtime.js`) in Karst's own installed dependency. A Karst install without the
 * package, with another version, or without that file is `client-missing`. `main` is the
 * package's resolved main entry.
 */
export function nodePinnedPiCliPath(main: string = pinnedPiMain()): string {
  const root = fileURLToPath(new URL("../", main));
  let manifest: { version?: unknown; bin?: { pi?: unknown } } = {};
  try {
    const bytes = readInstalledFile(root, "package.json", PI_PACKAGE);
    manifest = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch (error) {
    if (!(error instanceof InstalledDependencyDiagnosticError)) throw error;
  }
  const bin = manifest.bin?.pi;
  const cli = typeof bin === "string" ? join(root, bin) : undefined;
  if (manifest.version !== PINNED_PI_VERSION || cli === undefined || !existsSync(cli)) {
    throw new ProviderCommandError(
      "client-missing",
      `Karst's ${PI_PACKAGE} install is not the pinned ${PINNED_PI_VERSION} with its command`,
    );
  }
  return cli;
}

/** The native process of a provider command: the pinned Pi under this Node, or Claude on `PATH`. */
export function nodeProviderProcess(command: Pick<ProviderCommand, "harness" | "argv">): {
  readonly file: string;
  readonly args: readonly string[];
} {
  return command.harness === "pi"
    ? { file: process.execPath, args: [nodePinnedPiCliPath(), ...command.argv] }
    : { file: CLAUDE_EXECUTABLE, args: command.argv };
}

async function mkdirLeaf(path: string, mode: number): Promise<void> {
  try {
    await mkdir(path, { mode });
  } catch (error) {
    if (errnoCode(error) !== "EEXIST") throw error;
  }
  const stats = await lstat(path);
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw new Error(`${path} is not a real directory`);
  }
}

/** Owner-only atomic files: temporary write, chmod, rename. Removing an absent directory succeeds. */
export function nodeProviderConfigurationFiles(): ProviderConfigurationPort {
  return {
    async ensureDirectory(path, mode) {
      await mkdirLeaf(path, mode);
      await chmod(path, mode);
    },
    async replaceFile(path, content, mode) {
      const temporary = `${path}.${randomToken(8, "hex")}.tmp`;
      await writeFile(temporary, content, { mode, flag: "wx" });
      try {
        await chmod(temporary, mode);
        await rename(temporary, path);
      } catch (error) {
        await unlink(temporary).catch(() => undefined);
        throw error;
      }
    },
    async removeDirectory(path) {
      await rm(path, { recursive: true, force: true });
    },
  };
}

async function requireServiceOwnedTmpDirectory(
  project: LocatedProjectRoot,
  fs: ProjectRootFileSystem,
): Promise<string> {
  await requireRealKarstDirectory(project, fs);
  const tmp = join(project.karstDirectory, "tmp");
  let stats;
  try {
    stats = await fs.lstat(tmp);
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw controlPublicationFailed(
        project.controlSocketPath,
        "directory-unavailable",
        ".karst/tmp must be a real directory",
      );
    }
    throw error;
  }
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw controlPublicationFailed(
      project.controlSocketPath,
      "directory-unavailable",
      ".karst/tmp must be a real directory",
    );
  }
  return tmp;
}

/**
 * `.karst/tmp/agent`, the parent every launcher uses. Each launch materializes into its own
 * child directory; the Pi source-recovery record stays here, per project, not per launcher.
 */
export async function ensureAgentConfigurationDirectory(
  project: LocatedProjectRoot,
  fs: ProjectRootFileSystem,
  files: ProviderConfigurationPort,
): Promise<string> {
  const tmp = await requireServiceOwnedTmpDirectory(project, fs);
  const agent = join(tmp, "agent");
  await files.ensureDirectory(agent, 0o700);
  return agent;
}

/** How long a client `--help` probe may run before it is killed and refused. */
const PROBE_TIMEOUT_MS = 15_000;

/**
 * `command ...args` with stdout and stderr collected as text. ENOENT maps to `client-missing`; a
 * probe that does not finish within its deadline is killed and maps to `capability-unsupported`;
 * any output, whatever the exit status, is returned for capability preflight.
 */
export function nodeProbeProviderHelp(
  command: string,
  args: readonly string[] = ["--help"],
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(
        new ProviderCommandError(
          "capability-unsupported",
          `${command} ${args.join(" ")} did not finish within ${String(timeoutMs)} ms`,
        ),
      );
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(
        errnoCode(error) !== "ENOENT"
          ? error
          : new ProviderCommandError(
              "client-missing",
              `${command} is not installed or not on PATH`,
            ),
      );
    });
    child.once("exit", () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
  });
}
