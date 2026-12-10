/**
 * Plain lookups of installed files: a file under `node_modules` is trusted
 * and read where Node's package lookup finds it, never hashed or re-verified. A required file or
 * package that is absent refuses KST_INSTALLED_PACKAGE_MISSING.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

const COMPONENT = "installed-project-dependencies" as const;

export type MissingInstalledInputReason =
  | "package-missing"
  | "declared-input-missing"
  | "native-package-missing";

type MissingInstalledInputParams = Readonly<{
  component: typeof COMPONENT;
  reason: MissingInstalledInputReason;
  subject: string;
}>;

/** KST_INSTALLED_PACKAGE_MISSING: a required installed package or file is absent. */
export class InstalledDependencyDiagnosticError extends Error {
  readonly code = "KST_INSTALLED_PACKAGE_MISSING" as const;
  readonly fault = "system" as const;
  readonly params: MissingInstalledInputParams;
  readonly repair: Readonly<{
    id: "regenerate-project-installation";
    params: MissingInstalledInputParams;
  }>;

  constructor(params: MissingInstalledInputParams) {
    super(`KST_INSTALLED_PACKAGE_MISSING: ${JSON.stringify(params)}`);
    this.name = "InstalledDependencyDiagnosticError";
    this.params = params;
    this.repair = Object.freeze({ id: "regenerate-project-installation", params });
    Object.freeze(this);
  }
}

export function missingInstalledInput(
  reason: MissingInstalledInputReason,
  subject: string,
): InstalledDependencyDiagnosticError {
  return new InstalledDependencyDiagnosticError(
    Object.freeze({ component: COMPONENT, reason, subject }),
  );
}

/** Node's lookup of package `name` from `from`: the nearest `node_modules/<name>`, at its real path. */
export function installedPackageDirectory(name: string, from: string): string | undefined {
  for (let directory = from; ; directory = dirname(directory)) {
    const candidate = join(directory, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dirname(directory) === directory) return undefined;
  }
}

/** {@link installedPackageDirectory}, refusing KST_INSTALLED_PACKAGE_MISSING when the package is absent. */
export function requireInstalledPackageDirectory(name: string, from: string): string {
  const directory = installedPackageDirectory(name, from);
  if (directory === undefined) throw missingInstalledInput("package-missing", name);
  return directory;
}

/** The bytes of `path` under an installed package, refusing KST_INSTALLED_PACKAGE_MISSING when the file is absent. */
export function readInstalledFile(packageRoot: string, path: string, subject: string): Uint8Array {
  try {
    return readFileSync(join(packageRoot, path));
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === "ENOENT" || code === "ENOTDIR")
      throw missingInstalledInput("declared-input-missing", subject);
    throw error;
  }
}
