/**
 * The project's dependency state: the root manifest, the lockfile,
 * the dependency identity and the running release's packages, read once from the dependency
 * files. Nothing under `node_modules` is read or verified.
 */

import { asReleaseImageId, projectSourceContentId, type ReleaseImageId } from "@karst/atlas";
import {
  canonicalBytewiseCompare,
  hashCanonicalFieldTupleSync,
  hashCanonicalId,
  sha384Sri,
} from "@karst/crypto";

import { bareImportRuleV1, type BareImportRule } from "@karst/authoring/server-module-packages";
import { RELEASE_PATCHES } from "@karst/catalog/solid-ecosystem";
import {
  bothLockfiles,
  cdnUrlImport,
  DependencyRefusal,
  urlImportNotVendored,
  urlImportUnavailable,
  urlImportsVendored,
  vendoredFileChanged,
  type DependencyDiagnostic,
  type LockfileName,
} from "@karst/dependencies/diagnostics";
import { joinPath, memoryFileStore, type FileStore } from "@karst/dependencies/files";
import { readValidatedBrowserRuntimeProfile } from "@karst/os/browser-profile";
import { dependencyIdentity } from "@karst/dependencies/identity";
import {
  DEPENDENCY_GROUPS,
  parseLockfile,
  parseProjectManifest,
  type Lockfile,
  type LockfileFiles,
  type ProjectManifest,
} from "@karst/dependencies/lockfile";
import { LOCAL_KARST_RELEASE_SPECIFIER } from "@karst/dependencies/specifier";
import {
  cdnPackageImport,
  parseVendorLock,
  VENDOR_DIRECTORY,
  VENDOR_LOCK_PATH,
  type VendorLock,
} from "@karst/dependencies/vendor";
import { NormalizeError } from "@karst/nf-transform";
import {
  checkBareImport,
  checkReleasePackages,
  releasePackageNames,
  type ReleaseClosurePin,
  type ReleasePackages,
} from "@karst/dependencies/release";

import {
  decodeDependencyDerivation,
  dependencyDerivation,
  encodeDependencyDerivation,
  releaseCheckedId,
  type DependencyDerivationStore,
  type DependencyDerivationV1,
} from "./dependency-derivation.js";
import type { InstalledStyleNativesV1 } from "./installed-style-authority.js";
import type { DependencyContentIds, IdentifiedDependencyFilesV1 } from "./dependency-files.js";
import type { ReleaseMetadataV1 } from "./running-release.js";
import { RELEASE_DIRECT_PACKAGES } from "./release-direct-packages.js";

/** What the running release fixes in every project. */
export interface RunningReleaseDependencies {
  readonly digest: `b3:${string}`;
  /** The release packages: always the runtime's copies, importable without a declaration. */
  readonly packages: ReleasePackages;
  /**
   * What the release check holds: `packages` plus, in the browser runtime, the starter packages behind
   * the image's lowered files (`loweredPackages`), whose lowered copies stand for those versions.
   * They stay the project's packages for import admission and eject.
   */
  readonly checked: ReleasePackages;
}

export interface ProjectDependencies {
  /** The directory holding `package.json`, the lockfile and `node_modules`. */
  readonly root: string;
  /** The root `package.json`; empty when the project has none. */
  readonly manifest: ProjectManifest;
  /**
   * The lockfile model; its `manager` is the lockfile kind. Null for a project without one. It is
   * parsed on the first call unless the read already parsed it, and kept, so this dependency state
   * parses at most once. Only rare consumers call it (the library extension compile, dependency
   * transactions); a start and an ordinary edit read `installedPackageNames` and `styleNatives`.
   */
  readonly lockfile: () => Lockfile | null;
  /** The names of the lockfile's instances; empty without a lockfile. */
  readonly installedPackageNames: ReadonlySet<string>;
  /** The lockfile rows the style natives come from; null without a lockfile. */
  readonly styleNatives: InstalledStyleNativesV1 | null;
  readonly identity: `b3:${string}`;
  /**
   * The running release. Null from a source checkout, which has no release metadata: no release
   * check runs and the identity names the source checkout instead of a release digest.
   */
  readonly release: RunningReleaseDependencies | null;
  /**
   * Package names an authored bare import may use without declaring them (`checkBareImport`):
   * the release's packages with its closure pins, or from a source checkout the direct release
   * packages and `karst`.
   */
  readonly releasePackageNames: ReadonlySet<string>;
  /** `.karst/vendor/lock.json`: the vendored URL imports. */
  readonly vendor: VendorLock;
  /**
   * The encoded dependency derivation of a read under a release that had no history store to
   * write it to; the session writes it once into the history it creates.
   */
  readonly unstoredDerivation?: Uint8Array;
}

/** The release term of the identity of a project run from a source checkout. */
const SOURCE_CHECKOUT_RELEASE = "source-checkout";

const EMPTY_MANIFEST = new TextEncoder().encode("{}");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function closurePin(value: unknown): ReleaseClosurePin {
  if (
    !isRecord(value) ||
    typeof value.parent !== "string" ||
    typeof value.parentVersion !== "string" ||
    typeof value.dependency !== "string" ||
    typeof value.version !== "string"
  ) {
    throw new TypeError("release metadata has an invalid library partition pin");
  }
  return Object.freeze({
    parent: value.parent,
    parentVersion: value.parentVersion,
    dependency: value.dependency,
    version: value.version,
  });
}

/**
 * The running release's package set from one read of its metadata: `karst` at the metadata
 * version, the direct release packages, the library partition's closure pins and the
 * release-owned patches (`RELEASE_PATCHES`), and the checked set with the browser runtime's lowered
 * packages (`RunningReleaseDependencies.checked`). Null without a release (a source checkout).
 */
export function runningReleaseDependencies(
  release: ReleaseMetadataV1 | undefined,
  lowered: Readonly<Record<string, string>> = readValidatedBrowserRuntimeProfile()
    ?.loweredPackages ?? {},
): RunningReleaseDependencies | null {
  if (release === undefined) return null;
  const packages = releasePackagesOf(release.bytes);
  for (const [name, version] of Object.entries(lowered)) {
    const own = packages.packages[name];
    if (own !== undefined && own !== version)
      throw new TypeError(`the image lowers ${name}@${version}, not the release's ${own}`);
  }
  const checked =
    Object.keys(lowered).length === 0
      ? packages
      : Object.freeze({
          ...packages,
          packages: Object.freeze({ ...lowered, ...packages.packages }),
        });
  return Object.freeze({ digest: release.digest, packages, checked });
}

/** A release's package set from its `release-metadata.json` bytes; see {@link runningReleaseDependencies}. */
export function releasePackagesOf(metadataBytes: Uint8Array): ReleasePackages {
  let metadata: unknown;
  try {
    metadata = JSON.parse(new TextDecoder("utf-8", { ignoreBOM: true }).decode(metadataBytes));
  } catch {
    throw new TypeError("release metadata is malformed");
  }
  if (!isRecord(metadata) || typeof metadata.version !== "string") {
    throw new TypeError("release metadata has no version");
  }
  const partition = metadata.libraryPartition;
  if (!isRecord(partition) || !Array.isArray(partition.pins)) {
    throw new TypeError("release metadata has no library partition pins");
  }
  return Object.freeze({
    packages: Object.freeze({ ...RELEASE_DIRECT_PACKAGES, karst: metadata.version }),
    pins: Object.freeze(partition.pins.map(closurePin)),
    patches: Object.freeze(
      RELEASE_PATCHES.map(({ name, version }) => Object.freeze({ name, version })),
    ),
  });
}

export type { DependencyDiagnostic, ReleasePackages };

/**
 * The release check of accepted lockfile bytes outside a project root (portable eject),
 * and the integrity the lockfile records for the local `karst` release archive: null when
 * `karst` does not resolve from that archive or the lock records no integrity for it.
 */
export function checkAcceptedLockfile(
  files: LockfileFiles,
  release: ReleasePackages,
):
  | { readonly ok: true; readonly karstArchiveIntegrity: string | null }
  | { readonly ok: false; readonly diagnostic: DependencyDiagnostic } {
  let lockfile: Lockfile | null;
  try {
    lockfile = parseLockfile(files);
  } catch (error) {
    if (error instanceof DependencyRefusal) return { ok: false, diagnostic: error.diagnostic };
    throw error;
  }
  if (lockfile === null) return { ok: true, karstArchiveIntegrity: null };
  const refusal = checkReleasePackages(lockfile, release);
  if (refusal !== null) return { ok: false, diagnostic: refusal };
  return { ok: true, karstArchiveIntegrity: karstArchiveIntegrityOf(lockfile) };
}

/**
 * The integrity `lockfile` records for the local `karst` release archive
 * (`file:.karst-release/karst.tgz`): null when `karst` does not resolve from it or the entry
 * records none.
 */
export function karstArchiveIntegrityOf(lockfile: Lockfile): string | null {
  return (
    [...lockfile.instances.values()].find(
      (instance) =>
        instance.name === "karst" && instance.resolved === LOCAL_KARST_RELEASE_SPECIFIER,
    )?.integrity ?? null
  );
}

async function readOptional(files: FileStore, path: string): Promise<Uint8Array | undefined> {
  try {
    return await files.readFile(path);
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
}

/** Options of a dependency read (`readProjectDependencies`, `readProjectDependenciesOf`). */
export interface ProjectDependencyReadOptions {
  /**
   * Under a release, the derivation stored for the dependency identity replaces the lockfile parse,
   * the release check and the vendored-file check; a read whose checks pass stores its derivation.
   */
  readonly derivations?: DependencyDerivationStore;
  /**
   * A start without a history to store into: a read under a release keeps its encoded derivation
   * on the state (`ProjectDependencies.unstoredDerivation`) for the history the session creates.
   */
  readonly keepDerivation?: boolean;
}

/** Options of {@link readProjectDependenciesOf}, which reads exactly the rows it is given. */
export interface ProjectDependencyFilesReadOptions extends ProjectDependencyReadOptions {
  /**
   * The content ids (`projectSourceContentId`) the caller knows, by root-relative path: a row whose
   * bytes it holds an id for is not hashed, and a row hashed here is kept in it.
   */
  readonly contentIds?: DependencyContentIds;
}

/**
 * Read the project's dependency files under `root` (an absolute path in `files`), parse them and
 * check the lockfile against the running release. Throws a `DependencyRefusal` for both
 * lockfiles, an unsupported or malformed file, an unsupported dependency source, a project patch,
 * a release package mismatch or a vendored file that differs from its lock row. With a stored
 * derivation for the identity (see `ProjectDependencyReadOptions.derivations`), the lockfile is
 * not parsed and no check runs: these bytes passed them under this release.
 */
export function readProjectDependencies(
  input: {
    readonly files: FileStore;
    readonly root: string;
    readonly release: RunningReleaseDependencies | null;
    /**
     * Source mode only (`release` null): the bytes of the source runtime's authority lock, whose
     * `karst` and release packages the project's `node_modules` links. Its rows join the project's.
     * The source launcher reads them; the shipped reader takes bytes, never the runtime's path.
     */
    readonly sourceRuntimeLock?: Uint8Array;
  } & ProjectDependencyReadOptions,
): Promise<ProjectDependencies> {
  return readDependencyState({ ...input, contentIds: undefined });
}

/**
 * Source mode: the project's npm lock holds only its own packages; the source runtime's authority
 * lock (`packages/karst/scripts/prepare-source-runtime.mjs`) holds `karst` and the release packages
 * the start links into the project's `node_modules` (`source-project-packages.mjs`). The read takes
 * both: the authority's rows, the project's rows over them at a shared location, and the union of
 * the root dependencies. Project bytes that are not a lock object are left to the lockfile parse.
 */
function sourceRuntimeLockBytes(runtime: Uint8Array, own: Uint8Array | undefined): Uint8Array {
  type Lock = { packages?: Record<string, { dependencies?: Record<string, string> }> };
  let project: Lock = {};
  if (own !== undefined) {
    try {
      project = JSON.parse(new TextDecoder().decode(own)) as Lock;
    } catch {
      return own;
    }
    if (typeof project !== "object" || project === null) return own;
  }
  const authority = JSON.parse(new TextDecoder().decode(runtime)) as Lock;
  const projectRoot = project.packages?.[""] ?? {};
  return new TextEncoder().encode(
    JSON.stringify({
      ...authority,
      packages: {
        ...authority.packages,
        ...project.packages,
        "": {
          ...projectRoot,
          dependencies: {
            ...authority.packages?.[""]?.dependencies,
            ...projectRoot.dependencies,
          },
        },
      },
    }),
  );
}

async function readDependencyState(
  input: {
    readonly files: FileStore;
    readonly root: string;
    readonly release: RunningReleaseDependencies | null;
    readonly contentIds: DependencyContentIds | undefined;
    readonly sourceRuntimeLock?: Uint8Array;
  } & ProjectDependencyReadOptions,
): Promise<ProjectDependencies> {
  const { files, root, release, sourceRuntimeLock } = input;
  if (sourceRuntimeLock !== undefined && release !== null)
    throw new TypeError("a source runtime's packages join a project's only without a release");
  const [manifestBytes, ownNpmLock, pnpmLock, vendorLock] = await Promise.all(
    ["package.json", "package-lock.json", "pnpm-lock.yaml", VENDOR_LOCK_PATH].map((path) =>
      readOptional(files, joinPath(root, path)),
    ),
  );
  if (sourceRuntimeLock !== undefined && pnpmLock !== undefined)
    throw new TypeError("a source project's own packages are locked in package-lock.json");
  const npmLock =
    sourceRuntimeLock === undefined
      ? ownNpmLock
      : sourceRuntimeLockBytes(sourceRuntimeLock, ownNpmLock);
  const manifest = parseProjectManifest(manifestBytes ?? EMPTY_MANIFEST);
  if (npmLock !== undefined && pnpmLock !== undefined) throw new DependencyRefusal(bothLockfiles());
  const lockfiles: LockfileFiles = {
    ...(npmLock === undefined ? {} : { "package-lock.json": npmLock }),
    ...(pnpmLock === undefined ? {} : { "pnpm-lock.yaml": pnpmLock }),
  };
  const contentIdOf = async (path: string, bytes: Uint8Array | undefined) =>
    bytes === undefined
      ? null
      : input.contentIds === undefined
        ? await projectSourceContentId(bytes)
        : await input.contentIds.idOf(path, bytes);
  const lockfileName: LockfileName | null =
    npmLock !== undefined ? "package-lock.json" : pnpmLock !== undefined ? "pnpm-lock.yaml" : null;
  const lockfileId =
    lockfileName === null ? null : await contentIdOf(lockfileName, lockfiles[lockfileName]);
  const vendor = parseVendorLock(vendorLock ?? null);
  // The files the vendor lock names, each once, by path under the vendor directory.
  const vendored = new Map<string, Uint8Array | undefined>();
  for (const path of [...new Set([...vendor.modules.values()].map((row) => row.path))].sort(
    canonicalBytewiseCompare,
  ))
    vendored.set(path, await readOptional(files, joinPath(root, `${VENDOR_DIRECTORY}/${path}`)));
  const vendoredFiles: { path: string; contentId: string | null }[] = [];
  for (const [path, bytes] of vendored)
    vendoredFiles.push({
      path,
      contentId: await contentIdOf(`${VENDOR_DIRECTORY}/${path}`, bytes),
    });
  const identity = dependencyIdentity({
    manifest,
    lockfile: lockfileName === null ? null : { fileName: lockfileName, contentId: lockfileId! },
    vendorLock: await contentIdOf(VENDOR_LOCK_PATH, vendorLock),
    vendoredFiles,
    release: release?.digest ?? SOURCE_CHECKOUT_RELEASE,
  });
  const derives = release !== null && lockfileName !== null;
  const store = derives ? input.derivations : undefined;
  const checkedId = derives ? releaseCheckedId(release.checked) : undefined;
  const storedBytes = store === undefined ? undefined : await store.read(identity);
  let stored: DependencyDerivationV1 | undefined;
  try {
    stored =
      storedBytes === undefined ? undefined : decodeDependencyDerivation(storedBytes, checkedId!);
  } catch {
    stored = undefined;
  }
  let parsed: Lockfile | null | undefined;
  let derived: Pick<DependencyDerivationV1, "installedPackageNames" | "styleNatives"> | null =
    stored ?? null;
  let unstoredDerivation: Uint8Array | undefined;
  if (stored === undefined) {
    parsed = parseLockfile(lockfiles);
    checkVendoredFiles(vendor, vendored);
    if (parsed !== null) {
      if (release !== null) {
        const refusal = checkReleasePackages(parsed, release.checked);
        if (refusal !== null) throw new DependencyRefusal(refusal);
      }
      const derivation = dependencyDerivation(parsed, checkedId ?? "");
      derived = derivation;
      if (derives && (store !== undefined || input.keepDerivation === true)) {
        const bytes = encodeDependencyDerivation(derivation);
        // The stored copy only saves a later read's parse; failing to write it changes nothing else.
        if (store !== undefined) await store.write(identity, bytes).catch(() => undefined);
        else if (input.keepDerivation === true) unstoredDerivation = bytes;
      }
    }
  }
  const lockfile = () => (parsed ??= parseLockfile(lockfiles));
  return Object.freeze({
    root,
    manifest,
    lockfile,
    installedPackageNames: derived?.installedPackageNames ?? new Set<string>(),
    styleNatives: derived?.styleNatives ?? null,
    identity,
    release,
    releasePackageNames:
      release === null
        ? new Set([...Object.keys(RELEASE_DIRECT_PACKAGES), "karst"])
        : releasePackageNames(release.packages),
    vendor,
    ...(unstoredDerivation === undefined ? {} : { unstoredDerivation }),
  });
}

/** Every file the vendor lock names exists with the bytes it records (KST_VENDORED_FILE_MISMATCH otherwise). */
function checkVendoredFiles(
  vendor: VendorLock,
  vendored: ReadonlyMap<string, Uint8Array | undefined>,
): void {
  const checked = new Set<string>();
  for (const [url, row] of vendor.modules) {
    if (checked.has(row.path)) continue;
    checked.add(row.path);
    const bytes = vendored.get(row.path);
    if (bytes === undefined || sha384Sri(bytes) !== row.file) {
      throw new DependencyRefusal(
        vendoredFileChanged(
          url,
          `${VENDOR_DIRECTORY}/${row.path}`,
          bytes === undefined ? "missing" : "changed",
        ),
      );
    }
  }
}

/**
 * {@link readProjectDependencies} of exactly `files` (`readProjectDependencyFiles` rows) under
 * `root`: the identity names these bytes, not whatever the folder holds when it is read again.
 * `options.contentIds` must be ids of these rows' bytes.
 */
export function readProjectDependenciesOf(
  root: string,
  files: readonly { readonly path: string; readonly bytes: Uint8Array }[],
  release: RunningReleaseDependencies | null,
  options: ProjectDependencyFilesReadOptions = {},
): Promise<ProjectDependencies> {
  return readDependencyState({
    files: memoryFileStore(
      Object.fromEntries(files.map((file) => [joinPath(root, file.path), file.bytes])),
    ),
    root,
    release,
    contentIds: options.contentIds,
    ...(options.derivations === undefined ? {} : { derivations: options.derivations }),
    ...(options.keepDerivation === undefined ? {} : { keepDerivation: options.keepDerivation }),
  });
}

/**
 * The start's dependency read: each roster's ids join `contentIds`, the derivation comes from and
 * goes to `derivations` (kept on the state without one), and a read of the roster the previous
 * read saw (the install's check, then the read after an install that changed nothing) answers that
 * read's state, so the lockfile parses once.
 */
export function startDependencyReader(
  root: string,
  release: RunningReleaseDependencies | null,
  derivations: DependencyDerivationStore | undefined,
  contentIds: DependencyContentIds,
): (files: IdentifiedDependencyFilesV1) => Promise<ProjectDependencies> {
  let last:
    | {
        readonly files: IdentifiedDependencyFilesV1["files"];
        readonly state: Promise<ProjectDependencies>;
      }
    | undefined;
  return (files) => {
    if (last?.files === files.files) return last.state;
    contentIds.remember(files);
    const state = readProjectDependenciesOf(root, files.files, release, {
      contentIds,
      ...(derivations === undefined ? { keepDerivation: true } : { derivations }),
    });
    last = { files: files.files, state };
    return state;
  };
}

/**
 * The bare package import rule of server ESM and relaxed interpreted modules: a
 * direct dependency of the root manifest or a release package; anything else is KST_IMPORT_NOT_DIRECT_DEPENDENCY. Where
 * an admitted package is linked from is {@link runtimeOnlyPackagesOf}.
 */
export function bareImportRuleOf(
  dependencies: Pick<
    ProjectDependencies,
    "manifest" | "installedPackageNames" | "releasePackageNames" | "identity"
  >,
): BareImportRule {
  const input = Object.freeze({
    manifest: dependencies.manifest,
    installedPackageNames: dependencies.installedPackageNames,
    releasePackages: dependencies.releasePackageNames,
  });
  return bareImportRuleV1(dependencies.identity, (specifier) => {
    const refusal = checkBareImport(specifier, input);
    if (refusal === null) return null;
    if (refusal.code !== "KST_IMPORT_NOT_DIRECT_DEPENDENCY")
      throw new TypeError(`bare import check returned ${refusal.code}`);
    return refusal;
  });
}

/** The rule an authored URL import is checked by in normalization. */
export type UrlImportRule = (
  specifier: string,
  changeUrls: readonly string[],
) => NormalizeError | undefined;

/** Where URL imports are vendored: `local` projects, never in the browser runtime (`browser-runtime`). */
export type UrlVendoring = "local" | "browser-runtime";

const urlNotFetchedMessage = (url: string, browserRuntime: boolean) =>
  `import from ${JSON.stringify(url)} is not admitted: ${browserRuntime ? "the browser runtime" : "this service"} does not ` +
  "fetch URL imports; add a registry package with dependency_add, or copy the module into the project";

/** KST_URL_IMPORTS_NOW_VENDORED: the refused change's URLs are vendored; it admits when submitted again. */
export function urlImportsVendoredDiagnostic(
  urls: readonly string[],
  acceptedRevisionId: string | null,
) {
  const row = urlImportsVendored(urls, acceptedRevisionId);
  return Object.freeze({
    code: row.code,
    fault: row.fault,
    repair: row.repair,
    message:
      `${urls.map((url) => JSON.stringify(url)).join(", ")} ${urls.length === 1 ? "is" : "are"} vendored into .karst/vendor/` +
      `${acceptedRevisionId === null ? "" : ` (accepted revision ${acceptedRevisionId})`}; reread the source and submit the change again`,
  });
}

/** KST_URL_IMPORT_UNSUPPORTED where no URL is vendored, as a coded diagnostic row. */
export function urlImportUnavailableDiagnostic(url: string, browserRuntime: boolean) {
  const row = urlImportUnavailable(url, browserRuntime ? "browser-runtime" : "unavailable");
  return Object.freeze({
    code: row.code,
    fault: row.fault,
    message: urlNotFetchedMessage(url, browserRuntime),
    repair: row.repair,
  });
}

/**
 * The authored URL import rule: a known npm CDN URL refuses with KST_CDN_URL_IMPORT, whose repair
 * installs the package and imports it by name. In a local project a URL the vendor lock
 * lacks refuses with KST_URL_IMPORT_NOT_VENDORED, which the gate answers by vendoring it as a dependency change; in
 * the browser runtime every other URL refuses with KST_URL_IMPORT_UNSUPPORTED.
 */
export function urlImportRuleOf(
  dependencies: Pick<ProjectDependencies, "vendor" | "releasePackageNames">,
  vendoring: UrlVendoring,
): UrlImportRule {
  return (specifier, changeUrls) => {
    const cdn = cdnPackageImport(specifier);
    if (cdn !== null) {
      const name = `${cdn.name}${cdn.subpath}`;
      return new NormalizeError(
        "KST_CDN_URL_IMPORT",
        dependencies.releasePackageNames.has(cdn.name)
          ? `import from ${JSON.stringify(specifier)} names the release package ${cdn.name} on ${cdn.cdn}; import ${JSON.stringify(name)} instead`
          : `import from ${JSON.stringify(specifier)} names the npm package ${cdn.name} on ${cdn.cdn}; add it with dependency_add ` +
              `${JSON.stringify({ name: cdn.name, ...(cdn.range === null ? {} : { range: cdn.range }) })} and import ${JSON.stringify(name)}`,
        cdnUrlImport(specifier, cdn.name, cdn.range, cdn.subpath).repair,
      );
    }
    if (vendoring === "browser-runtime") {
      return new NormalizeError(
        "KST_URL_IMPORT_UNSUPPORTED",
        urlNotFetchedMessage(specifier, true),
        urlImportUnavailable(specifier, "browser-runtime").repair,
      );
    }
    if (dependencies.vendor.modules.has(specifier)) return undefined;
    const urls = [...new Set([specifier, ...changeUrls])]
      .filter((url) => cdnPackageImport(url) === null && !dependencies.vendor.modules.has(url))
      .sort();
    return new NormalizeError(
      "KST_URL_IMPORT_NOT_VENDORED",
      `import from ${JSON.stringify(specifier)} is not vendored yet: Karst fetches it ` +
        "and the modules it imports into .karst/vendor/ as a dependency change; submit the change again once it is accepted",
      urlImportNotVendored(specifier, urls).repair,
    );
  };
}

/** The packages of every release: always the runtime's copies, even when the project declares them. */
const RELEASE_PACKAGE_NAMES: ReadonlySet<string> = new Set([
  ...Object.keys(RELEASE_DIRECT_PACKAGES),
  "karst",
]);

/** A direct dependency served from the project's `node_modules`: declared and not a release package. */
function isProjectPackage(manifest: ProjectManifest, name: string): boolean {
  return (
    !RELEASE_PACKAGE_NAMES.has(name) &&
    DEPENDENCY_GROUPS.some((group) => Object.hasOwn(manifest[group], name))
  );
}

/**
 * The package names a server module links only from the runtime (the module executor's
 * `ModulePackageSources.runtimeOnly`): the release packages, and the release closure names the
 * project does not declare. A declared name comes only from the project.
 */
export function runtimeOnlyPackagesOf(
  dependencies: Pick<ProjectDependencies, "manifest" | "releasePackageNames">,
): readonly string[] {
  return Object.freeze(
    [...new Set([...RELEASE_PACKAGE_NAMES, ...dependencies.releasePackageNames])]
      .filter((name) => !isProjectPackage(dependencies.manifest, name))
      .sort(),
  );
}

/**
 * The `b3:` installed graph identity an ecosystem candidate and its checker selection name for
 * one roster (the candidate identity): the dependency identity and the sorted roster. Any
 * dependency change changes it, so a retained publication of another dependency state is held.
 */
export function ecosystemGraphIdentity(
  dependencyIdentity: `b3:${string}`,
  sortedRequestedSpecifiers: readonly string[],
): `b3:${string}` {
  return hashCanonicalFieldTupleSync("ecosystem-graph-v2", [
    dependencyIdentity,
    ...sortedRequestedSpecifiers,
  ]) as `b3:${string}`;
}

/**
 * The client image id of one published module set under a dependency identity. The modules
 * include the base library and the library link, so a source checkout's `"source-checkout"`
 * release term is covered by the library hash; the dependency identity covers the installed
 * tree the link was built from.
 */
export function clientImageIdOf(
  dependencyIdentity: `b3:${string}`,
  modules: readonly { readonly hash: string }[],
): ReleaseImageId {
  return asReleaseImageId(
    hashCanonicalId(
      "b3:",
      new TextEncoder().encode(
        ["client-image-v1", dependencyIdentity, ...modules.map((module) => module.hash)].join("\0"),
      ),
    ),
  );
}
