import { dirname, join, resolve } from "node:path";
import type { Stats } from "node:fs";
import type { BrowserRuntimeProfile } from "@karst/os/browser-profile";
import { nodeDuplexChannel } from "@karst/os/node";
import { projectIpcPaths } from "./project-ipc-paths.js";
import {
  parseKarstConfiguration,
  KARST_CONFIGURATION_FILENAME,
  type KarstConfiguration,
} from "./definition.js";
import { errnoCode, errorDetail } from "@karst/authoring-surface/project-diagnostic";
import {
  controlPublicationFailed,
  projectHostFailed,
  projectPathUnsupported,
  projectRootMissing,
  projectServiceRequired,
  karstConfigurationInvalid,
} from "./diagnostics.js";

export { KARST_CONFIGURATION_FILENAME } from "./definition.js";

export interface ProjectRootFileSystem {
  realpath(path: string): Promise<string>;
  lstat(path: string): Promise<Stats>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
}

export interface LocatedProjectRoot {
  readonly root: string;
  readonly configurationPath: string;
  readonly karstDirectory: string;
  readonly socketsDirectory: string;
  readonly controlSocketPath: string;
}

export interface ValidatedProjectRoot extends LocatedProjectRoot {
  readonly configuration: KarstConfiguration;
}

export type FixedControlSocketProbe = { readonly kind: "absent" } | { readonly kind: "ready" };

function locatedRoot(root: string, browserProfile?: BrowserRuntimeProfile): LocatedProjectRoot {
  const configurationPath = join(root, KARST_CONFIGURATION_FILENAME);
  const karstDirectory = join(root, ".karst");
  const { socketsDirectory, controlSocketPath } = projectIpcPaths(
    { root, karstDirectory },
    browserProfile,
  );
  return Object.freeze({
    root,
    configurationPath,
    karstDirectory,
    socketsDirectory,
    controlSocketPath,
  });
}

/**
 * KST_PROJECT_PATH_UNSUPPORTED for a project path with whitespace on macOS: there Karst reads a
 * child's command line through `ps`, which joins argv with spaces, so the path cannot be split
 * back. `karst create` refuses the same paths.
 */
export function assertProjectPathSupported(
  path: string,
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform === "darwin" && /\s/u.test(path)) throw projectPathUnsupported(path);
}

export async function locateProjectRoot(
  cwd: string,
  fs: ProjectRootFileSystem,
  browserProfile?: BrowserRuntimeProfile,
): Promise<LocatedProjectRoot> {
  let root: string;
  try {
    root = await fs.realpath(cwd);
  } catch (error) {
    const requested = resolve(cwd);
    if (errnoCode(error) === "ENOENT" || errnoCode(error) === "ENOTDIR") {
      throw projectRootMissing(requested);
    }
    throw projectHostFailed(requested, "root-canonicalization-failed", errorDetail(error), error);
  }
  return locatedRoot(root, browserProfile);
}

async function lstatProgram(
  fs: ProjectRootFileSystem,
  path: string,
  socketPath: string,
): Promise<Stats | undefined> {
  try {
    return await fs.lstat(path);
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw projectHostFailed(socketPath, "control-directory-failed", errorDetail(error), error);
  }
}

function refuseWrongProgramDirectory(located: LocatedProjectRoot, detail: string): never {
  throw controlPublicationFailed(located.controlSocketPath, "directory-unavailable", detail);
}

/**
 * Read-only node-type probe for the derived control socket. Does not accept
 * configuration or create state, so live inspect/agent can still reach a
 * running service when the saved marker is missing or invalid.
 */
export async function probeFixedControlSocket(
  located: LocatedProjectRoot,
  fs: ProjectRootFileSystem,
  browserProfile?: BrowserRuntimeProfile,
): Promise<FixedControlSocketProbe> {
  const karst = await lstatProgram(fs, located.karstDirectory, located.controlSocketPath);
  if (karst === undefined) return Object.freeze({ kind: "absent" });
  if (!karst.isDirectory() || karst.isSymbolicLink()) {
    refuseWrongProgramDirectory(located, ".karst must be a real directory");
  }
  const ipcDirectory = dirname(located.socketsDirectory);
  if (ipcDirectory !== located.karstDirectory) {
    const namespace = await lstatProgram(fs, ipcDirectory, located.controlSocketPath);
    if (namespace === undefined) return Object.freeze({ kind: "absent" });
    if (
      !namespace.isDirectory() ||
      namespace.isSymbolicLink() ||
      namespace.uid !== process.getuid!() ||
      (namespace.mode & 0o077) !== 0
    ) {
      refuseWrongProgramDirectory(
        located,
        "compact IPC directory must be real, private and owned by the current user",
      );
    }
  }
  const sockets = await lstatProgram(fs, located.socketsDirectory, located.controlSocketPath);
  if (sockets !== undefined && (!sockets.isDirectory() || sockets.isSymbolicLink())) {
    refuseWrongProgramDirectory(located, ".karst/sockets must be a real directory");
  }
  if (browserProfile !== undefined) {
    // A browser channel is a published address, not necessarily a file (the browser runtime creates
    // none, nor the sockets directory): only a connect tells absent from live.
    try {
      const connection = await nodeDuplexChannel.connect(located.controlSocketPath);
      connection.destroy();
    } catch (error) {
      if (errnoCode(error) === "ECONNREFUSED" || errnoCode(error) === "ENOENT") {
        return Object.freeze({ kind: "absent" });
      }
      throw controlPublicationFailed(
        located.controlSocketPath,
        "occupied-path",
        errorDetail(error),
      );
    }
    return Object.freeze({ kind: "ready" });
  }
  if (sockets === undefined) return Object.freeze({ kind: "absent" });
  const sock = await lstatProgram(fs, located.controlSocketPath, located.controlSocketPath);
  if (sock === undefined) return Object.freeze({ kind: "absent" });
  if (sock.isSymbolicLink() || !sock.isSocket()) {
    throw controlPublicationFailed(
      located.controlSocketPath,
      "occupied-path",
      "control.sock must be a real socket",
    );
  }
  return Object.freeze({ kind: "ready" });
}

export async function requireRealKarstDirectory(
  located: LocatedProjectRoot,
  fs: ProjectRootFileSystem,
): Promise<void> {
  const karst = await lstatProgram(fs, located.karstDirectory, located.controlSocketPath);
  if (karst === undefined) throw projectServiceRequired(located.root);
  if (!karst.isDirectory() || karst.isSymbolicLink()) {
    refuseWrongProgramDirectory(located, ".karst must be a real directory");
  }
}

export async function acceptKarstConfiguration(
  located: LocatedProjectRoot,
  fs: ProjectRootFileSystem,
): Promise<ValidatedProjectRoot> {
  let stats: Stats;
  try {
    stats = await fs.lstat(located.configurationPath);
  } catch (error) {
    if (errnoCode(error) === "ENOENT" || errnoCode(error) === "ENOTDIR") {
      throw projectRootMissing(located.root);
    }
    throw karstConfigurationInvalid(
      located.configurationPath,
      "unreadable",
      errorDetail(error),
      error,
    );
  }
  if (stats.isSymbolicLink()) {
    throw karstConfigurationInvalid(
      located.configurationPath,
      "configuration-symlink",
      "karst.config.json must not be a symbolic link",
    );
  }
  if (!stats.isFile()) {
    throw karstConfigurationInvalid(
      located.configurationPath,
      "configuration-not-file",
      "karst.config.json must be a regular file",
    );
  }
  let source: string;
  try {
    source = await fs.readFile(located.configurationPath, "utf8");
  } catch (error) {
    throw karstConfigurationInvalid(
      located.configurationPath,
      "unreadable",
      errorDetail(error),
      error,
    );
  }
  return Object.freeze({
    ...located,
    configuration: parseKarstConfiguration(source, located.configurationPath),
  });
}

export async function validateProjectRoot(
  cwd: string,
  fs: ProjectRootFileSystem,
  browserProfile?: BrowserRuntimeProfile,
): Promise<ValidatedProjectRoot> {
  return acceptKarstConfiguration(await locateProjectRoot(cwd, fs, browserProfile), fs);
}
