import { PROJECT_SHELL_ASSET_MANIFEST_FILE } from "@karst/browser-shell/project-browser-protocol";
import {
  type ProjectShellAssets,
  type ProjectShellPanelLibraryV1,
  projectShellAssetsFromBytes,
} from "@karst/browser-shell/project-shell-assets";
import {
  type InstalledKarstRuntimeAuthority,
  retainedInstalledKarstRuntimeFileBytesV1,
} from "./installed-runtime-authority.js";

/**
 * Load the browser shell from the exact bytes retained by the startup dependency epoch. `panel` is
 * the shell's Helm library from the release partition; without it the
 * shell reports Helm unavailable.
 */
export function loadFrozenProjectShellAssets(
  authority: InstalledKarstRuntimeAuthority,
  panel?: ProjectShellPanelLibraryV1,
): Promise<ProjectShellAssets> {
  const prefix = "frozen/project-browser/";
  return projectShellAssetsFromBytes(
    retainedInstalledKarstRuntimeFileBytesV1(
      authority,
      `${prefix}${PROJECT_SHELL_ASSET_MANIFEST_FILE}`,
    ),
    (path) => retainedInstalledKarstRuntimeFileBytesV1(authority, `${prefix}${path}`),
    panel,
  );
}
