import { sha256Hex } from "@karst/crypto";
import { join } from "node:path";
import {
  readValidatedBrowserRuntimeProfile,
  type BrowserRuntimeProfile,
} from "@karst/os/browser-profile";

export const PROJECT_IPC_SOCKET_PATH_MAX = process.platform === "darwin" ? 103 : 107;

/** Transport addresses only: durable state and lease authority retain the canonical root. */
export function projectIpcPaths(
  project: { readonly root: string; readonly karstDirectory: string },
  browserProfile: BrowserRuntimeProfile | undefined = readValidatedBrowserRuntimeProfile(),
) {
  let directory = project.karstDirectory;
  // These also bound the private .mXXXXXXXX/s and .cXXXXXXXX/s backing addresses.
  const required = [
    join(directory, "claims", "mutation.sock"),
    join(directory, "sockets", "control.sock"),
    join(directory, "sockets", "pglite.sock"),
  ];
  if (
    browserProfile === undefined &&
    process.platform !== "win32" &&
    required.some((path) => Buffer.byteLength(path, "utf8") > PROJECT_IPC_SOCKET_PATH_MAX)
  ) {
    const digest = sha256Hex(project.root);
    directory = join("/tmp", `t${process.getuid!()}-${digest}`);
  }
  const claimsDirectory = join(directory, "claims");
  const socketsDirectory = join(directory, "sockets");
  return Object.freeze({
    directory,
    claimsDirectory,
    socketsDirectory,
    mutationSocketPath: join(claimsDirectory, "mutation.sock"),
    controlSocketPath: join(socketsDirectory, "control.sock"),
  });
}
