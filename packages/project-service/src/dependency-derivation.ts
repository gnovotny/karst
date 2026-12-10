/**
 * The dependency derivation: what a start and an ordinary edit read from the lockfile, kept in
 * accepted history under the dependency identity (`readDependencyDerivation`). It holds the
 * names of the lock instances (bare import admission, program dependencies), the style native
 * rows (`installedStyleNatives`), and the release term of a release check these bytes passed.
 *
 * Every value is the output of the lockfile parser on the bytes the identity names, under the
 * release the identity names, so a parse now would give the same values. A derivation is written
 * only after a parse whose release check passed; the history checks its bytes against their id on
 * every read. Its release term (`releaseCheckedId`) must equal the running release's checked
 * packages, so the release check is skipped only for a release these bytes passed under.
 */
import type { NativeAcceptedProjectHistory } from "@karst/authoring/project-session";
import { canonicalJsonBytes, hashCanonicalId } from "@karst/crypto";
import type { Lockfile } from "@karst/dependencies/lockfile";
import { installedPackageNames, type ReleasePackages } from "@karst/dependencies/release";

import {
  installedStyleNatives,
  type InstalledStyleNativesV1,
} from "./installed-style-authority.js";

const DEPENDENCY_DERIVATION_SCHEMA = "karst.dependency-derivation.v1";

export interface DependencyDerivationV1 {
  /** The release check passed for these bytes under the release whose checked packages have this id. */
  readonly releaseCheckedId: string;
  readonly installedPackageNames: ReadonlySet<string>;
  readonly styleNatives: InstalledStyleNativesV1;
}

/** Where a start reads and writes derivations: the service's accepted history. */
export interface DependencyDerivationStore {
  /** The stored bytes of `dependencyIdentity`, or undefined when none is stored or they fail their check. */
  read(dependencyIdentity: string): Promise<Uint8Array | undefined>;
  write(dependencyIdentity: string, bytes: Uint8Array): Promise<void>;
}

/** The id of the packages a release check holds the lockfile to (`RunningReleaseDependencies.checked`). */
export function releaseCheckedId(checked: ReleasePackages): string {
  return hashCanonicalId(
    "b3:",
    canonicalJsonBytes({
      packages: checked.packages,
      pins: checked.pins,
      patches: checked.patches,
    }),
  );
}

/** The derivation of a parsed lockfile whose release check passed against `releaseCheckedId`. */
export function dependencyDerivation(
  lockfile: Lockfile,
  checkedId: string,
): DependencyDerivationV1 {
  return Object.freeze({
    releaseCheckedId: checkedId,
    installedPackageNames: installedPackageNames(lockfile),
    styleNatives: installedStyleNatives(lockfile),
  });
}

export function encodeDependencyDerivation(value: DependencyDerivationV1): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      schema: DEPENDENCY_DERIVATION_SCHEMA,
      releaseCheckedId: value.releaseCheckedId,
      installedPackageNames: [...value.installedPackageNames].sort(),
      styleNatives: value.styleNatives,
    }),
  );
}

type Row = { readonly name: string; readonly version: string; readonly integrity: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function row(value: unknown): Row {
  if (
    !isRecord(value) ||
    typeof value.name !== "string" ||
    typeof value.version !== "string" ||
    typeof value.integrity !== "string"
  )
    throw new TypeError("dependency derivation row is malformed");
  return Object.freeze({ name: value.name, version: value.version, integrity: value.integrity });
}

function nativeRows(value: unknown): InstalledStyleNativesV1["oxide"] {
  if (!isRecord(value) || !isRecord(value.dependencies))
    throw new TypeError("dependency derivation natives are malformed");
  return Object.freeze({
    wrapper: value.wrapper === null ? null : row(value.wrapper),
    dependencies: Object.freeze(
      Object.fromEntries(
        Object.entries(value.dependencies).map(([name, entry]) => [name, row(entry)]),
      ),
    ),
  });
}

/**
 * The stored derivation, or undefined when it is of another schema or its release term is not
 * `checkedId` (a release these bytes have not passed under). Malformed bytes throw.
 */
export function decodeDependencyDerivation(
  bytes: Uint8Array,
  checkedId: string,
): DependencyDerivationV1 | undefined {
  const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  if (
    !isRecord(value) ||
    value.schema !== DEPENDENCY_DERIVATION_SCHEMA ||
    value.releaseCheckedId !== checkedId
  )
    return undefined;
  const names = value.installedPackageNames;
  if (!Array.isArray(names) || !names.every((name) => typeof name === "string"))
    throw new TypeError("dependency derivation names are malformed");
  if (!isRecord(value.styleNatives))
    throw new TypeError("dependency derivation natives are malformed");
  return Object.freeze({
    releaseCheckedId: checkedId,
    installedPackageNames: new Set(names),
    styleNatives: Object.freeze({
      oxide: nativeRows(value.styleNatives.oxide),
      lightningcss: nativeRows(value.styleNatives.lightningcss),
    }),
  });
}

/** The derivation store of a service history: a row that fails its hash check reads as absent. */
export function historyDependencyDerivations(
  history: Pick<
    NativeAcceptedProjectHistory,
    "readDependencyDerivation" | "writeDependencyDerivation"
  >,
): DependencyDerivationStore {
  return Object.freeze({
    read: async (dependencyIdentity: string) => {
      const loaded = history.readDependencyDerivation(dependencyIdentity);
      return loaded.kind === "loaded" ? loaded.bytes : undefined;
    },
    write: (dependencyIdentity: string, bytes: Uint8Array) =>
      history.writeDependencyDerivation(dependencyIdentity, bytes),
  });
}
