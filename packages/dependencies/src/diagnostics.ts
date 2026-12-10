/**
 * Coded refusals of the lockfile model and the Karst installer.
 * Each carries its stable code and typed repair metadata; `docs/specs/diagnostics.md` owns their
 * meaning.
 */

/** Where a dependency file sits in the project root. */
export type DependencyFileName =
  | "package.json"
  | "package-lock.json"
  | "pnpm-lock.yaml"
  | ".karst/vendor/lock.json";
export type LockfileName = "package-lock.json" | "pnpm-lock.yaml";

export type DependencyFileReason =
  | "manifest-malformed"
  | "lockfile-malformed"
  | "lockfile-version"
  | "lockfile-workspace";
export type ReleaseEntryReason = "missing" | "duplicate" | "version";
export type ReleaseEntryParams =
  | {
      package: string;
      expected: string;
      reason: ReleaseEntryReason;
      entries: readonly NamedLockEntry[];
    }
  | {
      package: string;
      expected: string;
      reason: "pin";
      parent: string;
      parentEntry: string | null;
      entries: readonly NamedLockEntry[];
    };
export type DependencySourceReason = "npm-alias" | "local" | "git" | "http" | "no-integrity";
export type ImportRuleReason = "transitive-only" | "not-installed";

/** One lock entry named by a release-check refusal. */
export interface NamedLockEntry {
  readonly key: string;
  readonly version: string;
}

export type RegistryFailureReason = "network" | "status" | "malformed" | "missing-file";
export type ArchiveEntryReason = "link" | "type" | "path" | "format";
/**
 * Why a URL import is not vendored where it is written: the browser runtime, a service that runs
 * no dependency changes, or interpreted server code.
 */
export type UrlImportUnavailableReason = "browser-runtime" | "unavailable" | "interpreted-server";

export type UrlVendoringReason =
  | "network"
  | "status"
  | "not-utf8"
  | "too-large"
  | "too-many-files"
  | "graph-too-large";

type Shape<
  Code extends string,
  Params,
  RepairId extends string,
  RepairParams = Params,
  Fault extends "user" | "system" = "user",
> = {
  readonly code: Code;
  readonly fault: Fault;
  readonly params: Readonly<Params>;
  readonly repair: Readonly<{ id: RepairId; params: Readonly<RepairParams> }>;
};

export type DependencyDiagnostic =
  | Shape<"KST_MULTIPLE_LOCKFILES", { lockfiles: readonly LockfileName[] }, "remove-lockfile">
  | Shape<
      "KST_DEPENDENCY_FILE_MALFORMED",
      { file: DependencyFileName; reason: DependencyFileReason; detail: string },
      "fix-dependency-file"
    >
  | Shape<"KST_RELEASE_PACKAGE_ENTRY_INVALID", ReleaseEntryParams, "keep-release-package">
  | Shape<
      "KST_DEPENDENCY_SOURCE_UNSUPPORTED",
      {
        package: string;
        specifier: string;
        reason: DependencySourceReason;
        file: DependencyFileName;
        entry: string;
      },
      "use-registry-dependency",
      { package: string; specifier: string; reason: DependencySourceReason }
    >
  | Shape<"KST_PROJECT_PATCH_UNSUPPORTED", { patches: readonly string[] }, "remove-project-patch">
  | Shape<
      "KST_IMPORT_NOT_DIRECT_DEPENDENCY",
      { specifier: string; package: string; reason: ImportRuleReason },
      "add-direct-dependency",
      { package: string; specifier: string }
    >
  | Shape<
      "KST_PACKAGE_NOT_FOUND",
      { package: string; range: string; requiredBy: string },
      "check-dependency-name"
    >
  | Shape<
      "KST_REGISTRY_UNAVAILABLE",
      { package: string; url: string; reason: RegistryFailureReason; status: number | null },
      "retry-dependency-install",
      { url: string },
      "system"
    >
  | Shape<
      "KST_NO_VERSION_SATISFIES_RANGE",
      { package: string; range: string; requiredBy: string; latest: string | null },
      "change-dependency-range",
      { package: string; range: string; latest: string | null }
    >
  | Shape<
      "KST_ARCHIVE_INTEGRITY_MISMATCH",
      {
        package: string;
        version: string;
        location: string;
        url: string;
        expected: string | null;
        actual: string;
      },
      "update-dependency",
      { package: string }
    >
  | Shape<
      "KST_ARCHIVE_ENTRY_UNSUPPORTED",
      { package: string; version: string; entry: string; reason: ArchiveEntryReason },
      "replace-dependency",
      { package: string; version: string }
    >
  | Shape<
      "KST_PEER_EXCLUDES_RELEASE_VERSION",
      { package: string; location: string; peer: string; range: string; release: string },
      "choose-compatible-version",
      { package: string; peer: string; range: string }
    >
  | Shape<
      "KST_RELEASE_PATCH_NOT_APPLICABLE",
      { package: string; version: string; patch: string; file: string },
      "report-system-fault",
      { package: string; version: string; patch: string; file: string },
      "system"
    >
  | Shape<
      "KST_PEER_CONFLICT",
      {
        package: string;
        location: string;
        peer: string;
        range: string;
        found: string;
        foundLocation: string;
      },
      "resolve-peer-conflict",
      { package: string; peer: string; range: string; found: string }
    >
  | Shape<
      "KST_OVERRIDE_CONFLICTS_DIRECT_DEPENDENCY",
      { package: string; range: string; override: string },
      "change-dependency-range"
    >
  | Shape<
      "KST_RELEASE_PIN_OUTSIDE_RANGE",
      { package: string; location: string; dependency: string; range: string; pin: string },
      "choose-compatible-version",
      { package: string; dependency: string; range: string }
    >
  | Shape<
      "KST_RELEASE_PIN_CONFLICT",
      { dependency: string; versions: readonly string[] },
      "report-system-fault",
      { dependency: string; versions: readonly string[] },
      "system"
    >
  | Shape<
      "KST_CDN_URL_IMPORT",
      { url: string; package: string; range?: string; specifier: string },
      "install-cdn-package"
    >
  | Shape<
      "KST_URL_IMPORT_NOT_VENDORED",
      { url: string; urls: readonly string[] },
      "vendor-url-import"
    >
  | Shape<
      "KST_URL_IMPORT_UNSUPPORTED",
      { url: string; reason: UrlImportUnavailableReason },
      "replace-url-import"
    >
  | Shape<
      "KST_URL_VENDORING_FAILED",
      { url: string; importedBy?: string; reason: UrlVendoringReason; status?: number },
      "fix-url-import",
      { url: string; reason: UrlVendoringReason }
    >
  | Shape<"KST_URL_IMPORT_UNTYPED", { url: string }, "accept-untyped-url-import">
  | Shape<
      "KST_URL_IMPORTS_NOW_VENDORED",
      { urls: readonly string[]; acceptedRevisionId?: string },
      "resubmit-vendored-change"
    >
  | Shape<
      "KST_VENDORED_FILE_MISMATCH",
      { url: string; path: string; reason: "missing" | "changed" },
      "restore-vendored-file",
      { url: string; path: string }
    >;

export type DependencyDiagnosticCode = DependencyDiagnostic["code"];

/** A refusal thrown while reading dependency files; `diagnostic` is its plain data. */
export class DependencyRefusal extends Error {
  readonly diagnostic: DependencyDiagnostic;

  constructor(diagnostic: DependencyDiagnostic) {
    super(`${diagnostic.code}: ${JSON.stringify(diagnostic.params)}`);
    this.name = "DependencyRefusal";
    this.diagnostic = diagnostic;
  }
}

function frozen<T extends DependencyDiagnostic>(diagnostic: T): T {
  Object.freeze(diagnostic.params);
  Object.freeze(diagnostic.repair.params);
  Object.freeze(diagnostic.repair);
  return Object.freeze(diagnostic);
}

export function bothLockfiles(): DependencyDiagnostic {
  const params = { lockfiles: Object.freeze(["package-lock.json", "pnpm-lock.yaml"] as const) };
  return frozen({
    code: "KST_MULTIPLE_LOCKFILES",
    fault: "user",
    params,
    repair: { id: "remove-lockfile", params },
  });
}

export function unsupportedDependencyFile(
  file: DependencyFileName,
  reason: DependencyFileReason,
  detail: string,
): DependencyDiagnostic {
  const params = { file, reason, detail };
  return frozen({
    code: "KST_DEPENDENCY_FILE_MALFORMED",
    fault: "user",
    params,
    repair: { id: "fix-dependency-file", params },
  });
}

const frozenEntries = (entries: readonly NamedLockEntry[]) =>
  Object.freeze(entries.map((entry) => Object.freeze({ ...entry })));

export function releaseEntryMismatch(
  name: string,
  expected: string,
  reason: ReleaseEntryReason,
  entries: readonly NamedLockEntry[],
): DependencyDiagnostic {
  const params = { package: name, expected, reason, entries: frozenEntries(entries) };
  return frozen({
    code: "KST_RELEASE_PACKAGE_ENTRY_INVALID",
    fault: "user",
    params,
    repair: { id: "keep-release-package", params },
  });
}

/** A closure pin's edge broken: `parentEntry` is the failing parent instance, null when none exists. */
export function releasePinMismatch(
  dependency: string,
  expected: string,
  parent: string,
  parentEntry: string | null,
  entries: readonly NamedLockEntry[],
): DependencyDiagnostic {
  const params = {
    package: dependency,
    expected,
    reason: "pin" as const,
    parent,
    parentEntry,
    entries: frozenEntries(entries),
  };
  return frozen({
    code: "KST_RELEASE_PACKAGE_ENTRY_INVALID",
    fault: "user",
    params,
    repair: { id: "keep-release-package", params },
  });
}

export function unsupportedDependencySource(
  name: string,
  specifier: string,
  reason: DependencySourceReason,
  file: DependencyFileName,
  entry: string,
): DependencyDiagnostic {
  return frozen({
    code: "KST_DEPENDENCY_SOURCE_UNSUPPORTED",
    fault: "user",
    params: { package: name, specifier, reason, file, entry },
    repair: { id: "use-registry-dependency", params: { package: name, specifier, reason } },
  });
}

export function projectPatch(patches: readonly string[]): DependencyDiagnostic {
  const params = { patches: Object.freeze([...patches]) };
  return frozen({
    code: "KST_PROJECT_PATCH_UNSUPPORTED",
    fault: "user",
    params,
    repair: { id: "remove-project-patch", params },
  });
}

export function importNotDirect(
  specifier: string,
  name: string,
  reason: ImportRuleReason,
): DependencyDiagnostic {
  return frozen({
    code: "KST_IMPORT_NOT_DIRECT_DEPENDENCY",
    fault: "user",
    params: { specifier, package: name, reason },
    repair: { id: "add-direct-dependency", params: { package: name, specifier } },
  });
}

/** The registry has no package of that name (HTTP 404 for its metadata). */
export function packageNotFound(
  name: string,
  range: string,
  requiredBy: string,
): DependencyDiagnostic {
  const params = { package: name, range, requiredBy };
  return frozen({
    code: "KST_PACKAGE_NOT_FOUND",
    fault: "user",
    params,
    repair: { id: "check-dependency-name", params },
  });
}

/** Metadata or an archive could not be fetched or read. In a browser a 404 is a `network` failure. */
export function registryUnavailable(
  name: string,
  url: string,
  reason: RegistryFailureReason,
  status: number | null,
): DependencyDiagnostic {
  return frozen({
    code: "KST_REGISTRY_UNAVAILABLE",
    fault: "system",
    params: { package: name, url, reason, status },
    repair: { id: "retry-dependency-install", params: { url } },
  });
}

export function noSatisfyingVersion(
  name: string,
  range: string,
  requiredBy: string,
  latest: string | null,
): DependencyDiagnostic {
  return frozen({
    code: "KST_NO_VERSION_SATISFIES_RANGE",
    fault: "user",
    params: { package: name, range, requiredBy, latest },
    repair: { id: "change-dependency-range", params: { package: name, range, latest } },
  });
}

export function integrityMismatch(
  name: string,
  version: string,
  location: string,
  url: string,
  expected: string | null,
  actual: string,
): DependencyDiagnostic {
  return frozen({
    code: "KST_ARCHIVE_INTEGRITY_MISMATCH",
    fault: "user",
    params: { package: name, version, location, url, expected, actual },
    repair: { id: "update-dependency", params: { package: name } },
  });
}

export function unsupportedArchiveEntry(
  name: string,
  version: string,
  entry: string,
  reason: ArchiveEntryReason,
): DependencyDiagnostic {
  return frozen({
    code: "KST_ARCHIVE_ENTRY_UNSUPPORTED",
    fault: "user",
    params: { package: name, version, entry, reason },
    repair: { id: "replace-dependency", params: { package: name, version } },
  });
}

/** Peer-range warning: `package` at `location` peers on a release package outside the release's version. */
export function releasePeerOutsideRange(
  name: string,
  location: string,
  peer: string,
  range: string,
  release: string,
): DependencyDiagnostic {
  return frozen({
    code: "KST_PEER_EXCLUDES_RELEASE_VERSION",
    fault: "user",
    params: { package: name, location, peer, range, release },
    repair: { id: "choose-compatible-version", params: { package: name, peer, range } },
  });
}

/** A release-owned patch does not apply to the verified archive of its exact version: a release defect. */
export function releasePatchMismatch(
  name: string,
  version: string,
  patch: string,
  file: string,
): DependencyDiagnostic {
  const params = { package: name, version, patch, file };
  return frozen({
    code: "KST_RELEASE_PATCH_NOT_APPLICABLE",
    fault: "system",
    params,
    repair: { id: "report-system-fault", params },
  });
}

/** A peer edge whose shared copy is outside its range; the installer never adds a private copy. */
export function peerConflict(
  name: string,
  location: string,
  peer: string,
  range: string,
  found: string,
  foundLocation: string,
): DependencyDiagnostic {
  return frozen({
    code: "KST_PEER_CONFLICT",
    fault: "user",
    params: { package: name, location, peer, range, found, foundLocation },
    repair: { id: "resolve-peer-conflict", params: { package: name, peer, range, found } },
  });
}

/**
 * A direct dependency an override holds at another spec. npm refuses the manifest (`EOVERRIDE`)
 * unless the dependency is declared at exactly the override's value.
 */
export function overrideConflictsWithDirectDependency(
  name: string,
  range: string,
  override: string,
): DependencyDiagnostic {
  const params = { package: name, range, override };
  return frozen({
    code: "KST_OVERRIDE_CONFLICTS_DIRECT_DEPENDENCY",
    fault: "user",
    params,
    repair: { id: "change-dependency-range", params },
  });
}

/** Pin warning: `package` at `location` asks for `dependency` in `range`; a closure pin holds it at `pin`, outside the range. */
export function closurePinOutsideRange(
  name: string,
  location: string,
  dependency: string,
  range: string,
  pin: string,
): DependencyDiagnostic {
  return frozen({
    code: "KST_RELEASE_PIN_OUTSIDE_RANGE",
    fault: "user",
    params: { package: name, location, dependency, range, pin },
    repair: { id: "choose-compatible-version", params: { package: name, dependency, range } },
  });
}

/** The release's closure pins hold one dependency at two versions, which no top-level npm override can: a release defect. */
export function closurePinsConflict(
  dependency: string,
  versions: readonly string[],
): DependencyDiagnostic {
  const params = { dependency, versions: Object.freeze([...versions]) };
  return frozen({
    code: "KST_RELEASE_PIN_CONFLICT",
    fault: "system",
    params,
    repair: { id: "report-system-fault", params },
  });
}

/** An authored import of a known npm CDN URL; the repair installs the package and imports it by name. */
export function cdnUrlImport(
  url: string,
  name: string,
  range: string | null,
  subpath: string,
): Extract<DependencyDiagnostic, { code: "KST_CDN_URL_IMPORT" }> {
  const params = {
    url,
    package: name,
    ...(range === null ? {} : { range }),
    specifier: `${name}${subpath}`,
  };
  return frozen({
    code: "KST_CDN_URL_IMPORT",
    fault: "user",
    params,
    repair: { id: "install-cdn-package", params },
  });
}

/**
 * An authored URL import the vendor lock does not record; locally the gate vendors it.
 * `urls` names every URL of the change the lock lacks, `url` among them, so one pass vendors all.
 */
export function urlImportNotVendored(
  url: string,
  urls: readonly string[],
): Extract<DependencyDiagnostic, { code: "KST_URL_IMPORT_NOT_VENDORED" }> {
  const params = { url, urls: Object.freeze([...urls]) };
  return frozen({
    code: "KST_URL_IMPORT_NOT_VENDORED",
    fault: "user",
    params,
    repair: { id: "vendor-url-import", params },
  });
}

/** A URL import where none is vendored or bound (`reason`). */
export function urlImportUnavailable(
  url: string,
  reason: UrlImportUnavailableReason,
): Extract<DependencyDiagnostic, { code: "KST_URL_IMPORT_UNSUPPORTED" }> {
  const params = { url, reason };
  return frozen({
    code: "KST_URL_IMPORT_UNSUPPORTED",
    fault: "user",
    params,
    repair: { id: "replace-url-import", params },
  });
}

/** A module of a URL import graph could not be fetched or stored; `importedBy` absent for the authored URL. */
export function urlVendoringFailed(
  url: string,
  importedBy: string | undefined,
  reason: UrlVendoringReason,
  status?: number,
): Extract<DependencyDiagnostic, { code: "KST_URL_VENDORING_FAILED" }> {
  return frozen({
    code: "KST_URL_VENDORING_FAILED",
    fault: "user",
    params: {
      url,
      ...(importedBy === undefined ? {} : { importedBy }),
      reason,
      ...(status === undefined ? {} : { status }),
    },
    repair: { id: "fix-url-import", params: { url, reason } },
  });
}

/**
 * The URLs a submitted change was refused for are vendored now; the change settled `stale` and
 * admits when submitted again. `acceptedRevisionId` is the vendoring revision (absent when another
 * change had already vendored them).
 */
export function urlImportsVendored(
  urls: readonly string[],
  acceptedRevisionId: string | null,
): Extract<DependencyDiagnostic, { code: "KST_URL_IMPORTS_NOW_VENDORED" }> {
  const params = {
    urls: Object.freeze([...urls]),
    ...(acceptedRevisionId === null ? {} : { acceptedRevisionId }),
  };
  return frozen({
    code: "KST_URL_IMPORTS_NOW_VENDORED",
    fault: "user",
    params,
    repair: { id: "resubmit-vendored-change", params },
  });
}

/** A file `.karst/vendor/lock.json` records is missing or holds other bytes than the lock's sha384. */
export function vendoredFileChanged(
  url: string,
  path: string,
  reason: "missing" | "changed",
): Extract<DependencyDiagnostic, { code: "KST_VENDORED_FILE_MISMATCH" }> {
  return frozen({
    code: "KST_VENDORED_FILE_MISMATCH",
    fault: "user",
    params: { url, path, reason },
    repair: { id: "restore-vendored-file", params: { url, path } },
  });
}

/** Warning: a vendored URL that sent no `X-TypeScript-Types` header is typed `any`. */
export function untypedUrlImport(
  url: string,
): Extract<DependencyDiagnostic, { code: "KST_URL_IMPORT_UNTYPED" }> {
  const params = { url };
  return frozen({
    code: "KST_URL_IMPORT_UNTYPED",
    fault: "user",
    params,
    repair: { id: "accept-untyped-url-import", params },
  });
}
