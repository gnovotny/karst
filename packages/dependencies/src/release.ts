// oxlint-disable-next-line typescript/triple-slash-reference -- semver.d.ts is a script declaring the ambient "semver" module; consumers compiling this source need the reference
/// <reference path="./semver.d.ts" />
/**
 * The release's packages in a project lockfile and the rule for authored bare
 * imports. Both read only the lockfile model (or its instance names) and the root manifest.
 */
import semver from "semver";
import {
  closurePinsConflict,
  DependencyRefusal,
  importNotDirect,
  projectPatch,
  releasePeerOutsideRange,
  releaseEntryMismatch,
  releasePinMismatch,
  type DependencyDiagnostic,
} from "./diagnostics.js";
import {
  DEPENDENCY_GROUPS,
  packageNameOf,
  type LockedInstance,
  type Lockfile,
  type ProjectManifest,
} from "./lockfile.js";
import { LOCAL_KARST_RELEASE_SPECIFIER } from "./specifier.js";

/** A ranged edge in the release's library partition closure (`release-metadata.json` `libraryPartition.pins`). */
export interface ReleaseClosurePin {
  readonly parent: string;
  readonly parentVersion: string;
  readonly dependency: string;
  readonly version: string;
}

/** What the running release fixes in every project. */
export interface ReleasePackages {
  /** Each release package (`karst`, the Solid core, `@solidjs/router`, ...) to its exact version. */
  readonly packages: Readonly<Record<string, string>>;
  readonly pins: readonly ReleaseClosurePin[];
  /** Release-owned patches (`RELEASE_PATCHES`). */
  readonly patches: readonly { readonly name: string; readonly version: string }[];
}

/**
 * The closure pins as top-level npm `overrides`, `dependency@^version` to `version`: every edge to
 * `dependency` whose range meets `^version` resolves exactly `version`, along any path.
 * - Top level: npm applies a rule scoped to a package across its whole subtree, and gives a node
 *   reached along differently scoped paths their common ancestor's rules. A rule scoped to the
 *   pin's parent then held a descendant's edge in `npm install`'s tree and not in `npm ci`'s, which
 *   rejected the lockfile.
 * - `^version`: npm accepts any node in an overridden edge's own range that is outside the rule's
 *   key range, so a `dependency@version` key leaves the edge free to share a newer version already
 *   placed. The cost: every edge whose range intersects `^version` is held at `version`, also one
 *   that excludes it, such as `^7.0.0` against `7.0.0-next.7` (the installer warns, KST_RELEASE_PIN_OUTSIDE_RANGE).
 * npm takes the first rule a key matches in `package.json` order, so the pin rules come first.
 * One dependency held at two versions throws KST_RELEASE_PIN_CONFLICT: no top-level rule holds both.
 */
export function npmClosurePinOverrides(pins: readonly ReleaseClosurePin[]): Record<string, string> {
  const overrides: Record<string, string> = {};
  const versions = new Map<string, string>();
  for (const pin of pins) {
    const prior = versions.get(pin.dependency);
    if (prior !== undefined && prior !== pin.version) {
      throw new DependencyRefusal(closurePinsConflict(pin.dependency, [prior, pin.version]));
    }
    versions.set(pin.dependency, pin.version);
    overrides[`${pin.dependency}@^${pin.version}`] = pin.version;
  }
  return overrides;
}

/** Release package names, closure pins included. */
export function releasePackageNames(release: ReleasePackages): ReadonlySet<string> {
  return new Set([
    ...Object.keys(release.packages),
    ...release.pins.flatMap((pin) => [pin.parent, pin.dependency]),
  ]);
}

const named = (instances: readonly LockedInstance[]) =>
  instances.map(({ key, version }) => ({ key, version }));

/**
 * The release check.
 * - Each direct release package has exactly one lock entry, at the release's version. `karst` is
 *   satisfied by the local release archive whatever version it records, or by the release's
 *   registry version.
 * - Each closure pin holds as an edge: some instance of `parent@parentVersion` exists, and every
 *   such instance resolves `dependency` to an instance at `version`. Other copies of a closure-only
 *   package are admitted.
 * - No pnpm patch the release does not own.
 * Returns the first failure (direct packages by name, then pins in order), or null.
 */
export function checkReleasePackages(
  lockfile: Lockfile,
  release: ReleasePackages,
): DependencyDiagnostic | null {
  const byName = new Map<string, LockedInstance[]>();
  for (const instance of lockfile.instances.values()) {
    const rows = byName.get(instance.name) ?? [];
    rows.push(instance);
    byName.set(instance.name, rows);
  }
  for (const name of Object.keys(release.packages).sort()) {
    const expected = release.packages[name]!;
    const entries = byName.get(name) ?? [];
    if (entries.length === 0) return releaseEntryMismatch(name, expected, "missing", []);
    if (entries.length > 1)
      return releaseEntryMismatch(name, expected, "duplicate", named(entries));
    const [entry] = entries;
    const local = name === "karst" && entry!.resolved === LOCAL_KARST_RELEASE_SPECIFIER;
    if (!local && entry!.version !== expected)
      return releaseEntryMismatch(name, expected, "version", named(entries));
  }
  for (const pin of release.pins) {
    const parent = `${pin.parent}@${pin.parentVersion}`;
    const parents = (byName.get(pin.parent) ?? []).filter(
      (instance) => instance.version === pin.parentVersion,
    );
    if (parents.length === 0)
      return releasePinMismatch(pin.dependency, pin.version, parent, null, []);
    for (const instance of parents) {
      const target = lockfile.instances.get(instance.dependencies[pin.dependency] ?? "");
      if (target?.version !== pin.version) {
        return releasePinMismatch(
          pin.dependency,
          pin.version,
          parent,
          instance.key,
          target === undefined ? [] : named([target]),
        );
      }
    }
  }
  const owned = new Set(release.patches.map(({ name, version }) => `${name}@${version}`));
  const added = lockfile.patches.filter((patch) => !owned.has(patch));
  return added.length === 0 ? null : projectPatch(added);
}

/**
 * The rule for an authored bare import: its package must be a direct dependency of the
 * root manifest or a release package. `specifier` is a bare package specifier; relative, URL and
 * `node:` specifiers are the caller's to route elsewhere. Returns the refusal, or null.
 */
export function checkBareImport(
  specifier: string,
  input: {
    readonly manifest: ProjectManifest;
    /** The names of the lockfile's instances (`installedPackageNames`). */
    readonly installedPackageNames: ReadonlySet<string>;
    readonly releasePackages: ReadonlySet<string>;
  },
): DependencyDiagnostic | null {
  const name = packageNameOf(specifier);
  if (input.releasePackages.has(name)) return null;
  if (DEPENDENCY_GROUPS.some((group) => Object.hasOwn(input.manifest[group], name))) return null;
  return importNotDirect(
    specifier,
    name,
    input.installedPackageNames.has(name) ? "transitive-only" : "not-installed",
  );
}

/** The package names of every lock instance, the set `checkBareImport` reads. */
export function installedPackageNames(lockfile: Lockfile | null): ReadonlySet<string> {
  return new Set(lockfile === null ? [] : [...lockfile.instances.values()].map((row) => row.name));
}

/**
 * Peer-range warnings of the instances at `keys`: each declared peer on a release package whose
 * range excludes the release's version (`versions`, name to exact version). A manager installs
 * such a package against the release's copy; the warning names the package and range.
 */
export function releasePeerWarnings(
  lockfile: Lockfile,
  versions: Readonly<Record<string, string>>,
  keys: Iterable<string>,
): readonly DependencyDiagnostic[] {
  const warnings: DependencyDiagnostic[] = [];
  for (const key of keys) {
    const instance = lockfile.instances.get(key);
    if (instance === undefined) continue;
    for (const [peer, range] of Object.entries(instance.peerDependencies).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    )) {
      const release = versions[peer];
      if (release === undefined || semver.validRange(range) === null) continue;
      if (!semver.satisfies(release, range, { includePrerelease: true })) {
        warnings.push(releasePeerOutsideRange(instance.name, instance.key, peer, range, release));
      }
    }
  }
  return Object.freeze(warnings);
}
