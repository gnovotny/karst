import {
  chmod,
  link,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import type { ProjectConfigurationFileSystem } from "./configuration-commands.js";
import type { ProjectRootFileSystem } from "./project-root.js";
import type { ProjectSecretsFileSystem } from "./project-secrets.js";
import { nodeDuplexChannel } from "@karst/os/node";
import type { ControlFileSystem, ControlServerDependencies } from "./control-server.js";

export const nodeProjectRootFileSystem: ProjectRootFileSystem = Object.freeze({
  realpath,
  lstat,
  readFile,
});

/** The configuration route's reads and atomic replacement of `karst.config.json`. */
export const nodeProjectConfigurationFileSystem: ProjectConfigurationFileSystem = Object.freeze({
  ...nodeProjectRootFileSystem,
  writeFile: (
    path: string,
    data: string,
    options: { readonly flag: "wx"; readonly mode: number },
  ) => writeFile(path, data, { encoding: "utf8", flag: options.flag, mode: options.mode }),
  rename,
  unlink,
});

/** The secrets route's reads of `.env` and its atomic replacement through `.karst/`. */
export const nodeProjectSecretsFileSystem: ProjectSecretsFileSystem = Object.freeze({
  lstat,
  readFile: (path: string) => readFile(path),
  mkdir,
  writeFile: (
    path: string,
    data: string,
    options: { readonly flag: "wx"; readonly mode: number },
  ) => writeFile(path, data, { encoding: "utf8", flag: options.flag, mode: options.mode }),
  chmod,
  rename,
  unlink,
});

export const nodeControlFileSystem: ControlFileSystem = Object.freeze({
  chmod,
  link,
  lstat,
  mkdir,
  readdir,
  rename,
  rmdir,
  unlink,
});

export const nodeProjectEntropy = Object.freeze({
  randomToken: () => globalThis.crypto.randomUUID().replaceAll("-", ""),
});

/** The control channel's platform, which the agent server uses too: the caller's, else Node's. */
export function controlDependenciesOf(dependencies: {
  readonly control?: ControlServerDependencies;
}): ControlServerDependencies {
  return (
    dependencies.control ?? {
      fs: nodeControlFileSystem,
      channel: nodeDuplexChannel,
      randomToken: nodeProjectEntropy.randomToken,
    }
  );
}
