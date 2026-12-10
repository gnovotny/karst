/**
 * The selected type checker's authority over the project's installed tree.
 *
 * The compiler, the Karst Strada server, tsrs and every declaration are found by Node's package
 * lookup under the directory holding `node_modules`; nothing is hashed or copied. The dependency
 * identity names the installed files, so it is part of the authority identity.
 */
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import {
  INSTALLED_STRADA_COMPILER_VERSION,
  INSTALLED_TSRS_COMPILER_VERSION,
  INSTALLED_TSRS_VERSION,
  installedCheckerAuthorityDescriptorV1,
  installedCheckerParserCompilerAuthorityIdV1,
  STRADA_LSP_SERVER_REVISION,
  type InstalledCheckerAuthorityV1,
  type InstalledCheckerProjectDialectV1,
  type InstalledTypeCheckerV1,
} from "@karst/ts-checker";

import {
  installedAuthorityAcquisitionMeterV1,
  type InstalledAuthorityAcquisitionWorkV1,
  type ObserveInstalledAuthorityAcquisitionV1,
} from "./installed-authority-acquisition.js";
import type { ProjectDependencies } from "./project-dependencies.js";

const COMPILER_NAME = "typescript" as const;
/** The Karst Strada LSP server, bundled into the installed `karst` release. */
const STRADA_SERVER_PATH = "dist/strada-lsp-server.js" as const;
/** The release's patched TypeScript (`assemble-release.mjs` `copyReleaseTypeScript`). */
const STRADA_COMPILER_PATH = "dist/typescript" as const;

export type TypeCheckerDependenciesV1 = Pick<ProjectDependencies, "root" | "identity" | "release">;

export interface InstalledCheckerAuthorityAcquisitionV1 {
  readonly authority: InstalledCheckerAuthorityV1;
  readonly authorityId: `b3:${string}`;
  readonly parserCompilerAuthorityId: `b3:${string}`;
  readonly work: InstalledAuthorityAcquisitionWorkV1;
}

/** Typed cold failure retains partial acquisition work. */
export class InstalledCheckerAuthorityError extends Error {
  readonly code = "KST_TYPE_CHECKER_FAILED" as const;
  readonly fault = "system" as const;
  readonly tsCode = 0;
  readonly repair = Object.freeze({
    id: "fix-verdict-lane-config" as const,
    params: Object.freeze({ tsCode: 0 }),
  });

  constructor(
    readonly reason: string,
    readonly work: InstalledAuthorityAcquisitionWorkV1,
    cause?: unknown,
  ) {
    super(`KST_TYPE_CHECKER_FAILED: installed type checker authority refused: ${reason}`, {
      cause,
    });
    this.name = "InstalledCheckerAuthorityError";
    Object.freeze(this);
  }
}

interface InstalledPackageV1 {
  /** The package's real directory. */
  readonly root: string;
  readonly version: unknown;
  readonly optionalDependencies: unknown;
}

/**
 * The package manifest in `directory`, observed and required to name `name` (`label` names it in
 * refusals), with the directory's real path; undefined when absent.
 */
function readManifest(
  directory: string,
  name: string,
  label: string,
  observe: ObserveInstalledAuthorityAcquisitionV1,
): InstalledPackageV1 | undefined {
  const manifest = join(directory, "package.json");
  let bytes: Buffer;
  observe({ kind: "file-read-started", path: manifest });
  try {
    bytes = readFileSync(manifest);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
  observe({ kind: "file-read-completed", path: manifest, bytes: bytes.byteLength });
  const parsed = JSON.parse(bytes.toString("utf8")) as {
    name?: unknown;
    version?: unknown;
    optionalDependencies?: unknown;
  };
  if (parsed.name !== name) throw new TypeError(`${label} manifest names ${String(parsed.name)}`);
  return Object.freeze({
    root: realpathSync(directory),
    version: parsed.version,
    optionalDependencies: parsed.optionalDependencies,
  });
}

/** Node's lookup of `name` from `directory`: the nearest `node_modules/<name>`, followed to its real path. */
function lookupPackage(
  name: string,
  directory: string,
  label: string,
  observe: ObserveInstalledAuthorityAcquisitionV1,
): InstalledPackageV1 {
  for (let at = directory; ; at = dirname(at)) {
    const found = readManifest(join(at, "node_modules", name), name, label, observe);
    if (found !== undefined) return found;
    if (dirname(at) === at) throw new TypeError(`${label} is not installed`);
  }
}

function requireVersion(pkg: InstalledPackageV1, version: string, label: string): void {
  if (pkg.version !== version) {
    throw new TypeError(`${label} is ${String(pkg.version)}, not ${version}`);
  }
}

function requireFile(path: string, label: string): string {
  if (!statSync(path, { throwIfNoEntry: false })?.isFile())
    throw new TypeError(`${label} is absent`);
  return path;
}

/**
 * Strada is the `karst` release's own patched `typescript@6.0.3` (`dist/typescript/`, the copy the
 * release's processes load), with the Karst Strada server script from the same package.
 */
function stradaCompiler(root: string, observe: ObserveInstalledAuthorityAcquisitionV1) {
  const karst = lookupPackage("karst", root, "installed karst runtime package", observe);
  const label = "installed Strada compiler";
  const compiler = readManifest(
    join(karst.root, STRADA_COMPILER_PATH),
    COMPILER_NAME,
    label,
    observe,
  );
  if (compiler === undefined) throw new TypeError(`${label} is absent`);
  requireVersion(compiler, INSTALLED_STRADA_COMPILER_VERSION, label);
  return Object.freeze({
    executableFile: requireFile(
      join(karst.root, STRADA_SERVER_PATH),
      "installed Strada server script",
    ),
    compilerDirectory: compiler.root,
  });
}

let hostTsrsPlatformPackage: string | undefined;

/**
 * `@tsrs/<platform>-<arch>[-<libc>]`, as tsrs's own launcher names it: Linux packages carry `gnu`
 * when Node reports a glibc runtime, else `musl`; other platforms carry no libc suffix.
 */
function tsrsPlatformPackageName(): string {
  if (hostTsrsPlatformPackage !== undefined) return hostTsrsPlatformPackage;
  // No reverse DNS lookups for open sockets while the report is built.
  (process.report as { excludeNetwork?: boolean }).excludeNetwork = true;
  const libc =
    process.platform !== "linux"
      ? ""
      : (process.report.getReport() as { header?: { glibcVersionRuntime?: unknown } }).header
            ?.glibcVersionRuntime === undefined
        ? "-musl"
        : "-gnu";
  return (hostTsrsPlatformPackage = `@tsrs/${process.platform}-${process.arch}${libc}`);
}

/**
 * Tsrs is the exact `tsrs` package of the `karst` release. Its host platform package,
 * found from it, holds the native executable. A host tsrs does not build for refuses.
 */
function tsrsCompiler(root: string, observe: ObserveInstalledAuthorityAcquisitionV1) {
  const karst = lookupPackage("karst", root, "installed karst runtime package", observe);
  const tsrs = lookupPackage("tsrs", karst.root, "installed tsrs package", observe);
  requireVersion(tsrs, INSTALLED_TSRS_VERSION, "installed tsrs package");
  const platformName = tsrsPlatformPackageName();
  const platforms = tsrs.optionalDependencies;
  if (
    platforms === null ||
    typeof platforms !== "object" ||
    !Object.hasOwn(platforms, platformName)
  ) {
    throw new TypeError(
      `tsrs ${INSTALLED_TSRS_VERSION} has no platform package for this host (${platformName})`,
    );
  }
  const platform = lookupPackage(
    platformName,
    tsrs.root,
    "installed tsrs platform package",
    observe,
  );
  requireVersion(platform, INSTALLED_TSRS_VERSION, "installed tsrs platform package");
  return Object.freeze({
    executableFile: requireFile(join(platform.root, "tsrs"), "installed tsrs native executable"),
  });
}

function buildInstalledTypeCheckerAuthorityV1(
  dependencies: TypeCheckerDependenciesV1,
  fileRoutes: boolean,
  projectDialect: InstalledCheckerProjectDialectV1,
  checker: InstalledTypeCheckerV1,
  observe: ObserveInstalledAuthorityAcquisitionV1,
): Omit<InstalledCheckerAuthorityAcquisitionV1, "work"> {
  const installedRoot = resolve(dependencies.root);
  const shared = Object.freeze({
    revision: 2 as const,
    protocol: "lsp-stdio-v1" as const,
    compilerName: COMPILER_NAME,
    installedRoot,
    dependencyIdentity: dependencies.identity,
    compilerIdentity: dependencies.release?.digest ?? dependencies.identity,
    fileRoutes,
    projectDialect,
  });
  const authority: InstalledCheckerAuthorityV1 =
    checker === "strada"
      ? Object.freeze({
          ...shared,
          ...stradaCompiler(installedRoot, observe),
          checker: "strada" as const,
          compilerVersion: INSTALLED_STRADA_COMPILER_VERSION,
          serverRevision: STRADA_LSP_SERVER_REVISION,
        })
      : Object.freeze({
          ...shared,
          ...tsrsCompiler(installedRoot, observe),
          checker: "tsrs" as const,
          tsrsVersion: INSTALLED_TSRS_VERSION,
          compilerVersion: INSTALLED_TSRS_COMPILER_VERSION,
        });
  const descriptor = installedCheckerAuthorityDescriptorV1(authority);
  observe({ kind: "identity-hash-started" });
  const authorityId = descriptor.authorityId;
  observe({ kind: "identity-hash-completed", bytes: descriptor.bytes.byteLength });
  return Object.freeze({
    authority,
    authorityId,
    parserCompilerAuthorityId: installedCheckerParserCompilerAuthorityIdV1(authority),
  });
}

/** Acquisitions per installed root, for its current dependency identity only. */
const acquisitionsByRoot = new Map<
  string,
  {
    readonly identity: string;
    readonly rows: Map<string, InstalledCheckerAuthorityAcquisitionV1>;
  }
>();

/**
 * Acquire the selected checker's authority over the installed tree. `fileRoutes` is the admission
 * configuration's `routing.pages === "files"`.
 */
export function installedTypeCheckerAuthority(
  dependencies: TypeCheckerDependenciesV1,
  fileRoutes: boolean,
  projectDialect: InstalledCheckerProjectDialectV1,
  checker: InstalledTypeCheckerV1,
): InstalledCheckerAuthorityAcquisitionV1 {
  const root = resolve(dependencies.root);
  let retained = acquisitionsByRoot.get(root);
  if (retained?.identity !== dependencies.identity) {
    retained = { identity: dependencies.identity, rows: new Map() };
    acquisitionsByRoot.set(root, retained);
  }
  const key = JSON.stringify([checker, projectDialect.sourceSha256, fileRoutes]);
  const prior = retained.rows.get(key);
  if (prior !== undefined) return prior;
  const meter = installedAuthorityAcquisitionMeterV1();
  let acquired: InstalledCheckerAuthorityAcquisitionV1;
  try {
    acquired = Object.freeze({
      ...buildInstalledTypeCheckerAuthorityV1(
        dependencies,
        fileRoutes,
        projectDialect,
        checker,
        meter.observe,
      ),
      work: meter.work(),
    });
  } catch (error) {
    throw new InstalledCheckerAuthorityError(
      error instanceof Error ? error.message : String(error),
      meter.work(),
      error,
    );
  }
  retained.rows.set(key, acquired);
  return acquired;
}
