import { resolve } from "node:path";

import { readInstalledFile, requireInstalledPackageDirectory } from "./installed-input.js";
import { ecosystemGraphIdentity, type ProjectDependencies } from "./project-dependencies.js";

/** The installed `karst` package a project runs: its frozen inputs and runtime files. */
export interface InstalledKarstRuntimeAuthority {
  /** The dependency state's graph identity (`ecosystemGraphIdentity` of the empty roster). */
  readonly installedGraphIdentity: `b3:${string}`;
  readonly packageRoot: string;
  /**
   * A prepared source runtime's compiled partition, valid for the dependency state the runtime was
   * prepared with (`shippedLibraryPartitionBytes`).
   */
  readonly libraryPartitionPath?: string;
  /**
   * Test seam, when the runtime ships no partition: the URL of a module whose
   * `libraryPartitionStore` (`LibraryPartitionStoreV1`) offers a partition compiled earlier. The
   * start reuses it as a dependency change reuses its predecessor's, only while every answer its
   * compile read is the same, and gives the store what it compiles otherwise.
   */
  readonly libraryPartitionStore?: string;
}

/** The bytes of one file of the installed Karst package; KST_INSTALLED_PACKAGE_MISSING when it is absent. */
export function retainedInstalledKarstRuntimeFileBytesV1(
  authority: InstalledKarstRuntimeAuthority,
  path: string,
): Uint8Array {
  return readInstalledFile(authority.packageRoot, path, `karst/${path}`);
}

/**
 * The installed `karst` package of the dependency root: Node's lookup of `karst` from
 * `dependencies.root`, or `packageRoot` when given. Refuses KST_INSTALLED_PACKAGE_MISSING when the package is absent;
 * each file read refuses KST_INSTALLED_PACKAGE_MISSING when that file is absent.
 */
export function installedKarstRuntimeAuthority(
  dependencies: Pick<ProjectDependencies, "root" | "identity">,
  packageRoot: string = requireInstalledPackageDirectory("karst", dependencies.root),
  libraryPartitionPath?: string,
  libraryPartitionStore?: string,
): InstalledKarstRuntimeAuthority {
  return Object.freeze({
    installedGraphIdentity: ecosystemGraphIdentity(dependencies.identity, []),
    packageRoot: resolve(packageRoot),
    ...(libraryPartitionPath === undefined
      ? {}
      : { libraryPartitionPath: resolve(libraryPartitionPath) }),
    ...(libraryPartitionStore === undefined ? {} : { libraryPartitionStore }),
  });
}
