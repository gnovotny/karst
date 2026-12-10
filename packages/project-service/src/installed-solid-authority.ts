import type { InstalledPackageTypesV1 } from "@karst/authoring/installed-package-types";

import type { ProjectDependencies } from "./project-dependencies.js";

/** Stable host diagnostic for an unusable installed Solid verdict authority. */
export class InstalledSolidAuthorityError extends Error {
  readonly code = "KST_TYPE_CHECKER_FAILED" as const;
  readonly fault = "system" as const;
  readonly tsCode = 0;
  readonly repair = Object.freeze({
    id: "fix-verdict-lane-config" as const,
    params: Object.freeze({ tsCode: 0 }),
  });

  constructor(
    readonly reason: string,
    detail: string,
    cause?: unknown,
  ) {
    super(
      `KST_TYPE_CHECKER_FAILED: installed Solid verdict authority refused (${reason}): ${detail}`,
      { cause },
    );
    this.name = "InstalledSolidAuthorityError";
    Object.freeze(this);
  }
}

const installedPackageTypes = new WeakMap<
  Pick<ProjectDependencies, "root" | "identity">,
  InstalledPackageTypesV1
>();

/**
 * Where template fills and the component type port read installed Solid declarations: the project's
 * `node_modules`, on demand. The dependency identity names those files.
 */
export function installedPackageTypesV1(
  dependencies: Pick<ProjectDependencies, "root" | "identity">,
): InstalledPackageTypesV1 {
  let types = installedPackageTypes.get(dependencies);
  if (types === undefined) {
    types = Object.freeze({ root: dependencies.root, identity: dependencies.identity });
    installedPackageTypes.set(dependencies, types);
  }
  return types;
}
