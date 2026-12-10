/**
 * Identities from dependency files. Neither hashes an installed file:
 * the lockfile is the identity of what `node_modules` holds.
 */
import {
  canonicalJsonBytes,
  hashCanonicalId,
  lengthPrefixedBytes,
  lengthPrefixedUtf8,
  uvarint,
} from "@karst/crypto";

import { DEPENDENCY_GROUPS, type Lockfile, type ProjectManifest } from "./lockfile.js";
import type { LockfileName } from "./diagnostics.js";

const DEPENDENCY_IDENTITY_DOMAIN = "dependency-identity-v3";
const BINDING_IDENTITY_DOMAIN = "dependency-binding-v1";

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

export interface DependencyIdentityInput {
  readonly manifest: ProjectManifest;
  /**
   * The lockfile's name and the content id of its exact bytes (`projectSourceContentId`), or null
   * for a project without one.
   */
  readonly lockfile: { readonly fileName: LockfileName; readonly contentId: string } | null;
  /** The content id of `.karst/vendor/lock.json`, or null when the project vendors nothing. */
  readonly vendorLock: string | null;
  /**
   * Each file the vendor lock names, by its path under `.karst/vendor/`, with the content id of
   * its bytes, or null when it is absent. Sorted by path, each path once.
   */
  readonly vendoredFiles: readonly { readonly path: string; readonly contentId: string | null }[];
  /** The running release's digest. */
  readonly release: string;
}

/**
 * The project's dependency identity: the dependency-relevant `package.json` fields, the content
 * ids of the lockfile, vendor lock and vendored file bytes, and the release digest. Fields such as `scripts` are
 * not part of it. The content ids are the ones accepted history checks the bytes against, so a
 * caller holding them from that read hashes no file again.
 */
export function dependencyIdentity(input: DependencyIdentityInput): `b3:${string}` {
  const manifest = {
    ...Object.fromEntries(DEPENDENCY_GROUPS.map((group) => [group, input.manifest[group]])),
    overrides: input.manifest.overrides,
    packageManager: input.manifest.packageManager,
  };
  const present = (contentId: string | null) =>
    contentId === null ? [uvarint(0)] : [uvarint(1), lengthPrefixedUtf8(contentId)];
  return hashCanonicalId(
    "b3:",
    concat([
      lengthPrefixedUtf8(DEPENDENCY_IDENTITY_DOMAIN),
      lengthPrefixedBytes(canonicalJsonBytes(manifest)),
      lengthPrefixedUtf8(input.lockfile?.fileName ?? ""),
      ...present(input.lockfile?.contentId ?? null),
      ...present(input.vendorLock),
      uvarint(input.vendoredFiles.length),
      ...input.vendoredFiles.flatMap((file) => [
        lengthPrefixedUtf8(file.path),
        ...present(file.contentId),
      ]),
      lengthPrefixedUtf8(input.release),
    ]),
  );
}

export interface BindingIdentityInput {
  readonly specifier: string;
  /** The lock instance the specifier's package resolves to. */
  readonly root: string;
  /**
   * Every lock instance the specifier's build reached, `root` included: npm lock locations or
   * pnpm snapshot keys (peer suffix included).
   */
  readonly instances: readonly string[];
  /** The resolution edges the build followed between them: `[from instance, dependency name, to instance]`. */
  readonly edges: readonly (readonly [string, string, string])[];
  /** The names a held root offers; absent for a full root. */
  readonly exports?: readonly string[];
  /** The base library URL the binding links against. */
  readonly library: string;
  /** Build mode: development or production. */
  readonly dev: boolean;
}

/**
 * Binding identity of one specifier: a canonical encoding of the lock instances its build
 * reached (each instance's key, name, version and integrity) and the edges between them, plus the
 * held-root `exports` term, the base library and the build mode. Instances the build did not
 * reach do not enter it, and no file is hashed.
 */
export function bindingIdentity(lockfile: Lockfile, input: BindingIdentityInput): `b3:${string}` {
  const keys = new Set(input.instances);
  if (!keys.has(input.root))
    throw new TypeError(
      `${input.specifier}: the binding root ${input.root} is not a reached instance`,
    );
  const instances = [...keys].sort().map((key) => {
    const instance = lockfile.instances.get(key);
    if (instance === undefined) throw new TypeError(`${input.specifier}: no lock instance ${key}`);
    return [key, instance.name, instance.version, instance.integrity];
  });
  const edges = [
    ...new Set(
      input.edges.map(([from, name, to]) => {
        if (!keys.has(from) || !keys.has(to))
          throw new TypeError(
            `${input.specifier}: edge ${from} -> ${to} leaves the reached instances`,
          );
        return JSON.stringify([from, name, to]);
      }),
    ),
  ].sort();
  const body = {
    specifier: input.specifier,
    root: input.root,
    instances,
    edges: edges.map((edge) => JSON.parse(edge) as unknown),
    library: input.library,
    dev: input.dev,
    ...(input.exports === undefined ? {} : { exports: [...input.exports].sort() }),
  };
  return hashCanonicalId(
    "b3:",
    concat([
      lengthPrefixedUtf8(BINDING_IDENTITY_DOMAIN),
      lengthPrefixedBytes(canonicalJsonBytes(body)),
    ]),
  );
}
