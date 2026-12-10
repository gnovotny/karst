/**
 * The lockfile model: `package-lock.json` v3 and `pnpm-lock.yaml` v9 read
 * into one set of package instances with their resolution edges. It reads only the bytes it is
 * given and trusts them: no `node_modules` lookup, no manifest cross-check. Unsupported sources
 * (npm aliases, `file:`/`link:`/git other than the release's `karst` archive, `http:`, and an
 * `https:` archive outside the registry without a recorded integrity) are refused here, before any
 * consumer sees them.
 */
import { workTimed } from "@karst/crypto/work";
import { parseAllDocuments } from "yaml";

import {
  DependencyRefusal,
  bothLockfiles,
  unsupportedDependencyFile,
  unsupportedDependencySource,
  type DependencyFileName,
  type DependencySourceReason,
  type LockfileName,
} from "./diagnostics.js";
import { isTarballUrl, unsupportedSource } from "./specifier.js";

/** The registry archives must come from unless the caller names the project's own. */
export const NPM_REGISTRY = "https://registry.npmjs.org/";

export const DEPENDENCY_GROUPS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;
export type DependencyGroup = (typeof DEPENDENCY_GROUPS)[number];

/** The dependency-relevant fields of the root `package.json`; other fields are not read. */
export interface ProjectManifest {
  readonly dependencies: Readonly<Record<string, string>>;
  readonly devDependencies: Readonly<Record<string, string>>;
  readonly optionalDependencies: Readonly<Record<string, string>>;
  readonly peerDependencies: Readonly<Record<string, string>>;
  /** npm `overrides` as written (a JSON value), or null when absent. */
  readonly overrides: unknown;
  readonly packageManager: string | null;
}

/** One installed package instance as the lockfile records it. */
export interface LockedInstance {
  /** npm: lock location (`node_modules/a/node_modules/b`); pnpm: snapshot key, peer suffix included. */
  readonly key: string;
  readonly name: string;
  readonly version: string;
  /** Null for npm bundled entries and archives the lock records without integrity. */
  readonly integrity: string | null;
  /** Archive URL or `file:` path when the lock records one. */
  readonly resolved: string | null;
  /** Dependency name to the instance key it resolves to (ordinary, optional and resolved peer edges). */
  readonly dependencies: Readonly<Record<string, string>>;
  /** Declared peer ranges. */
  readonly peerDependencies: Readonly<Record<string, string>>;
  /** Reachable only through the root's `devDependencies`. */
  readonly dev: boolean;
  /** Installed only optionally (npm `optional`, pnpm snapshot `optional`). */
  readonly optional: boolean;
  /** npm `inBundle`: the files come from the parent's archive; pnpm records none. */
  readonly bundled: boolean;
  /** npm records it; pnpm v9 does not (null). */
  readonly hasInstallScript: boolean | null;
  /** Platform restrictions; empty means any. */
  readonly os: readonly string[];
  readonly cpu: readonly string[];
  readonly libc: readonly string[];
}

export interface Lockfile {
  readonly manager: "npm" | "pnpm";
  readonly fileName: LockfileName;
  /** The root importer: each direct dependency name to its instance key. */
  readonly root: Readonly<Record<string, string>>;
  /** Every instance by key, in key order. */
  readonly instances: ReadonlyMap<string, LockedInstance>;
  /** pnpm `patchedDependencies` keys (`name@version`), sorted; npm records none. */
  readonly patches: readonly string[];
}

export interface LockfileFiles {
  readonly "package-lock.json"?: Uint8Array;
  readonly "pnpm-lock.yaml"?: Uint8Array;
}

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const order = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

function malformed(file: DependencyFileName, detail: string): DependencyRefusal {
  return new DependencyRefusal(
    unsupportedDependencyFile(
      file,
      file === "package.json" ? "manifest-malformed" : "lockfile-malformed",
      detail,
    ),
  );
}

function text(bytes: Uint8Array, file: DependencyFileName): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw malformed(file, "not UTF-8");
  }
}

function stringRecord(
  value: unknown,
  file: DependencyFileName,
  field: string,
): Readonly<Record<string, string>> {
  if (value === undefined) return Object.freeze({});
  if (!isRecord(value) || !Object.values(value).every((member) => typeof member === "string")) {
    throw malformed(file, field);
  }
  return Object.freeze({ ...(value as Record<string, string>) });
}

function readJson(bytes: Uint8Array, file: DependencyFileName): Json {
  const source = text(bytes, file);
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    throw malformed(file, "not JSON");
  }
  if (!isRecord(value)) throw malformed(file, "not an object");
  return value;
}

function stringList(value: unknown, file: DependencyFileName, field: string): readonly string[] {
  if (value === undefined) return Object.freeze([]);
  if (!Array.isArray(value) || !value.every((member) => typeof member === "string"))
    throw malformed(file, field);
  return Object.freeze([...value]);
}

/** The package a bare specifier names: `@scope/name` or `name`, without its subpath. */
export function packageNameOf(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}

/**
 * Why a recorded archive URL is unsupported: git hosts; outside the registry, any URL but
 * `https:`, and an `https:` one without the integrity it is checked against.
 */
function unsupportedArchive(
  name: string,
  url: string,
  registry: string,
  integrity: string | undefined,
): DependencySourceReason | null {
  if (url.startsWith("file:")) return unsupportedSource(name, url);
  if (/^(?:git\+|git:|github:)/u.test(url)) return "git";
  if (url.startsWith(registry)) return null;
  if (!isTarballUrl(url)) return "http";
  return integrity === undefined ? "no-integrity" : null;
}

function refuseSource(
  name: string,
  specifier: string,
  reason: DependencySourceReason,
  file: DependencyFileName,
  entry: string,
): never {
  throw new DependencyRefusal(unsupportedDependencySource(name, specifier, reason, file, entry));
}

/** Read the root `package.json`; refuses malformed JSON and unsupported dependency sources. */
export function parseProjectManifest(bytes: Uint8Array): ProjectManifest {
  const parsed = readJson(bytes, "package.json");
  const groups = Object.fromEntries(
    DEPENDENCY_GROUPS.map((group) => [group, stringRecord(parsed[group], "package.json", group)]),
  ) as Record<DependencyGroup, Readonly<Record<string, string>>>;
  for (const group of DEPENDENCY_GROUPS) {
    for (const [name, specifier] of Object.entries(groups[group]).sort(([left], [right]) =>
      order(left, right),
    )) {
      const reason = unsupportedSource(name, specifier);
      if (reason !== null)
        refuseSource(name, specifier, reason, "package.json", `${group}.${name}`);
    }
  }
  if (parsed.packageManager !== undefined && typeof parsed.packageManager !== "string") {
    throw malformed("package.json", "packageManager");
  }
  return Object.freeze({
    ...groups,
    overrides: parsed.overrides ?? null,
    packageManager: (parsed.packageManager as string | undefined) ?? null,
  });
}

/**
 * Read the project's lockfile. Null when neither lockfile is given (a new project);
 * both present is a refusal. Each parse is one `dependencies.lockfile-parse` work span.
 */
export function parseLockfile(
  files: LockfileFiles,
  options: { readonly registry?: string } = {},
): Lockfile | null {
  const npm = files["package-lock.json"];
  const pnpm = files["pnpm-lock.yaml"];
  const registry = options.registry ?? NPM_REGISTRY;
  if (npm !== undefined && pnpm !== undefined) throw new DependencyRefusal(bothLockfiles());
  if (npm !== undefined)
    return workTimed("dependencies.lockfile-parse", () => parseNpmLock(npm, registry));
  if (pnpm !== undefined)
    return workTimed("dependencies.lockfile-parse", () => parsePnpmLock(pnpm, registry));
  return null;
}

function versionRefusal(file: LockfileName, version: unknown): DependencyRefusal {
  return new DependencyRefusal(
    unsupportedDependencyFile(
      file,
      "lockfile-version",
      typeof version === "string" || typeof version === "number"
        ? String(version)
        : version === undefined
          ? "absent"
          : JSON.stringify(version),
    ),
  );
}

function freezeInstances(instances: LockedInstance[]): ReadonlyMap<string, LockedInstance> {
  return new Map(
    instances
      .sort((left, right) => order(left.key, right.key))
      .map((instance) => [instance.key, Object.freeze(instance)]),
  );
}

// ---------------------------------------------------------------------------------------------
// package-lock.json v3

const NPM: LockfileName = "package-lock.json";

interface NpmRow {
  readonly location: string;
  readonly raw: Json;
  readonly name: string;
  readonly dependencies: Readonly<Record<string, string>>;
  readonly devDependencies: Readonly<Record<string, string>>;
  readonly optionalDependencies: Readonly<Record<string, string>>;
  readonly peerDependencies: Readonly<Record<string, string>>;
}

const npmNameAt = (location: string) =>
  location.slice(location.lastIndexOf("node_modules/") + "node_modules/".length);

/** Node's lookup over lock locations: the nearest `node_modules/<name>` at or above `from`. */
function npmLookup(
  rows: ReadonlyMap<string, NpmRow>,
  from: string,
  name: string,
): string | undefined {
  let base = from;
  for (;;) {
    const candidate = base === "" ? `node_modules/${name}` : `${base}/node_modules/${name}`;
    if (rows.has(candidate)) return candidate;
    if (base === "") return undefined;
    const parent = base.lastIndexOf("/node_modules/");
    base = parent < 0 ? "" : base.slice(0, parent);
  }
}

function parseNpmLock(bytes: Uint8Array, registry: string): Lockfile {
  const parsed = readJson(bytes, NPM);
  if (parsed.lockfileVersion !== 3) throw versionRefusal(NPM, parsed.lockfileVersion);
  if (!isRecord(parsed.packages)) throw malformed(NPM, "packages");
  const entries = Object.entries(parsed.packages).sort(([left], [right]) => order(left, right));
  // A local directory is a `link` row plus a row at its target; refuse at the link, which names the package.
  for (const [location, raw] of entries) {
    if (isRecord(raw) && raw.link === true) {
      refuseSource(npmNameAt(location), `file:${String(raw.resolved)}`, "local", NPM, location);
    }
  }

  const rows = new Map<string, NpmRow>();
  for (const [location, raw] of entries) {
    if (!isRecord(raw)) throw malformed(NPM, `packages[${location}]`);
    const field = (name: string) => `packages[${location}].${name}`;
    const name = location === "" ? "" : npmNameAt(location);
    if (location !== "") {
      if (!location.startsWith("node_modules/") && !location.includes("/node_modules/")) {
        refuseSource(
          typeof raw.name === "string" ? raw.name : location,
          `file:${location}`,
          "local",
          NPM,
          location,
        );
      }
      if (raw.name !== undefined && typeof raw.name !== "string")
        throw malformed(NPM, field("name"));
      if (raw.name !== undefined && raw.name !== name) {
        refuseSource(name, `npm:${raw.name}@${String(raw.version)}`, "npm-alias", NPM, location);
      }
      if (typeof raw.version !== "string") throw malformed(NPM, field("version"));
      if (raw.integrity !== undefined && typeof raw.integrity !== "string")
        throw malformed(NPM, field("integrity"));
      if (raw.resolved !== undefined && typeof raw.resolved !== "string")
        throw malformed(NPM, field("resolved"));
      const resolved = raw.resolved as string | undefined;
      const reason =
        resolved === undefined
          ? null
          : unsupportedArchive(name, resolved, registry, raw.integrity as string | undefined);
      if (reason !== null) refuseSource(name, resolved!, reason, NPM, location);
    }
    rows.set(location, {
      location,
      raw,
      name,
      dependencies: stringRecord(raw.dependencies, NPM, field("dependencies")),
      devDependencies: stringRecord(raw.devDependencies, NPM, field("devDependencies")),
      optionalDependencies: stringRecord(
        raw.optionalDependencies,
        NPM,
        field("optionalDependencies"),
      ),
      peerDependencies: stringRecord(raw.peerDependencies, NPM, field("peerDependencies")),
    });
  }
  const rootRow = rows.get("");
  if (rootRow === undefined) throw malformed(NPM, 'packages[""]');
  for (const group of DEPENDENCY_GROUPS) {
    for (const [name, specifier] of Object.entries(rootRow[group]).sort(([left], [right]) =>
      order(left, right),
    )) {
      const reason = unsupportedSource(name, specifier);
      if (reason !== null)
        refuseSource(name, specifier, reason, NPM, `packages[""].${group}.${name}`);
    }
  }

  /** Edges of one row; a missing required edge means the lock is incomplete. */
  const edges = (
    row: NpmRow,
    required: readonly Readonly<Record<string, string>>[],
    optional: readonly Readonly<Record<string, string>>[],
  ): Record<string, string> => {
    const result: Record<string, string> = {};
    for (const [group, isRequired] of [
      ...required.map((g) => [g, true] as const),
      ...optional.map((g) => [g, false] as const),
    ]) {
      for (const dependency of Object.keys(group)) {
        if (result[dependency] !== undefined) continue;
        const target = npmLookup(rows, row.location, dependency);
        if (target !== undefined) result[dependency] = target;
        else if (isRequired) throw malformed(NPM, `${row.location || "<root>"} -> ${dependency}`);
      }
    }
    return Object.fromEntries(Object.entries(result).sort(([left], [right]) => order(left, right)));
  };

  const root = edges(
    rootRow,
    [rootRow.dependencies, rootRow.devDependencies],
    [rootRow.optionalDependencies, rootRow.peerDependencies],
  );
  const instances: LockedInstance[] = [];
  for (const row of rows.values()) {
    if (row.location === "") continue;
    const { raw } = row;
    instances.push({
      key: row.location,
      name: row.name,
      version: raw.version as string,
      integrity: (raw.integrity as string | undefined) ?? null,
      resolved: (raw.resolved as string | undefined) ?? null,
      dependencies: Object.freeze(
        edges(row, [row.dependencies], [row.optionalDependencies, row.peerDependencies]),
      ),
      peerDependencies: row.peerDependencies,
      dev: raw.dev === true,
      optional: raw.optional === true,
      bundled: raw.inBundle === true,
      hasInstallScript: raw.hasInstallScript === true,
      os: stringList(raw.os, NPM, `packages[${row.location}].os`),
      cpu: stringList(raw.cpu, NPM, `packages[${row.location}].cpu`),
      libc: stringList(raw.libc, NPM, `packages[${row.location}].libc`),
    });
  }
  return Object.freeze({
    manager: "npm",
    fileName: NPM,
    root: Object.freeze(root),
    instances: freezeInstances(instances),
    patches: Object.freeze([]),
  });
}

// ---------------------------------------------------------------------------------------------
// pnpm-lock.yaml v9

const PNPM: LockfileName = "pnpm-lock.yaml";

/** `name` of `name@rest`; the first `@` after a scope's leading one. */
function pnpmNameOf(key: string): string {
  const at = key.indexOf("@", 1);
  return at < 0 ? key : key.slice(0, at);
}

/** The `packages` key of a snapshot key: the snapshot key without its peer and patch suffix. */
function pnpmPackageKeyOf(snapshotKey: string): string {
  const name = pnpmNameOf(snapshotKey);
  const suffix = snapshotKey.indexOf("(", name.length);
  return suffix < 0 ? snapshotKey : snapshotKey.slice(0, suffix);
}

const PNPM_ALIAS = /^((?:@[^/()@]+\/)?[^/()@]+)@/u;

function parsePnpmLock(bytes: Uint8Array, registry: string): Lockfile {
  // With `packageManager` set, pnpm writes the manager's own lock as a first document; the
  // project's lock is the last one.
  const documents = parseAllDocuments(text(bytes, PNPM), { prettyErrors: false, uniqueKeys: true });
  const last = documents.at(-1);
  if (last === undefined || documents.some((document) => document.errors.length > 0))
    throw malformed(PNPM, "not YAML");
  let value: unknown;
  try {
    value = last.toJS({ maxAliasCount: 0 });
  } catch {
    throw malformed(PNPM, "not YAML");
  }
  if (!isRecord(value)) throw malformed(PNPM, "not an object");
  const parsed = value;
  if (String(parsed.lockfileVersion) !== "9.0") throw versionRefusal(PNPM, parsed.lockfileVersion);
  const importer = isRecord(parsed.importers) ? parsed.importers["."] : undefined;
  if (!isRecord(importer)) throw malformed(PNPM, "importers[.]");
  const others = Object.keys(parsed.importers as Json).filter((key) => key !== ".");
  if (others.length > 0) {
    throw new DependencyRefusal(
      unsupportedDependencyFile(PNPM, "lockfile-workspace", `importers[${others.sort(order)[0]}]`),
    );
  }
  for (const group of ["dependencies", "devDependencies", "optionalDependencies"] as const) {
    const members = importer[group];
    if (!isRecord(members)) continue;
    for (const [name, member] of Object.entries(members).sort(([left], [right]) =>
      order(left, right),
    )) {
      const specifier = isRecord(member) ? member.specifier : undefined;
      const reason = typeof specifier === "string" ? unsupportedSource(name, specifier) : null;
      if (reason !== null)
        refuseSource(name, specifier as string, reason, PNPM, `importers[.].${group}.${name}`);
    }
  }
  const packages = parsed.packages ?? {};
  const snapshots = parsed.snapshots ?? {};
  if (!isRecord(packages)) throw malformed(PNPM, "packages");
  if (!isRecord(snapshots)) throw malformed(PNPM, "snapshots");
  if (parsed.patchedDependencies !== undefined && !isRecord(parsed.patchedDependencies)) {
    throw malformed(PNPM, "patchedDependencies");
  }

  /** The snapshot key a dependency value names. */
  const target = (dependency: string, value: unknown, entry: string): string => {
    if (typeof value !== "string") throw malformed(PNPM, `${entry}.${dependency}`);
    if (value.startsWith("link:")) refuseSource(dependency, value, "local", PNPM, entry);
    const alias = PNPM_ALIAS.exec(value);
    if (alias !== null && alias[1] !== dependency)
      refuseSource(dependency, `npm:${value}`, "npm-alias", PNPM, entry);
    const key = alias === null ? `${dependency}@${value}` : value;
    if (!isRecord(snapshots[key])) throw malformed(PNPM, `${entry}.${dependency} -> ${key}`);
    return key;
  };
  const edgesOf = (
    groups: readonly unknown[],
    entry: string,
    read: (member: unknown) => unknown,
  ) => {
    const result: Record<string, string> = {};
    for (const group of groups) {
      if (group === undefined) continue;
      if (!isRecord(group)) throw malformed(PNPM, entry);
      for (const [dependency, member] of Object.entries(group))
        result[dependency] ??= target(dependency, read(member), entry);
    }
    return Object.fromEntries(Object.entries(result).sort(([left], [right]) => order(left, right)));
  };

  const importerVersion = (member: unknown) => (isRecord(member) ? member.version : undefined);
  const production = edgesOf(
    [importer.dependencies, importer.optionalDependencies],
    "importers[.]",
    importerVersion,
  );
  const root = {
    ...production,
    ...edgesOf([importer.devDependencies], "importers[.]", importerVersion),
  };

  const instances: LockedInstance[] = [];
  for (const [key, snapshot] of Object.entries(snapshots)) {
    if (!isRecord(snapshot)) throw malformed(PNPM, `snapshots[${key}]`);
    const packageKey = pnpmPackageKeyOf(key);
    const entry = packages[packageKey];
    if (!isRecord(entry) || !isRecord(entry.resolution))
      throw malformed(PNPM, `packages[${packageKey}]`);
    const name = pnpmNameOf(packageKey);
    const locator = packageKey.slice(name.length + 1);
    const resolution = entry.resolution;
    if (resolution.integrity !== undefined && typeof resolution.integrity !== "string") {
      throw malformed(PNPM, `packages[${packageKey}].resolution.integrity`);
    }
    if (resolution.tarball !== undefined && typeof resolution.tarball !== "string") {
      throw malformed(PNPM, `packages[${packageKey}].resolution.tarball`);
    }
    const tarball = resolution.tarball as string | undefined;
    if (resolution.type === "git" || resolution.gitHosted === true)
      refuseSource(name, tarball ?? locator, "git", PNPM, packageKey);
    if (resolution.type === "directory") refuseSource(name, locator, "local", PNPM, packageKey);
    const reason =
      tarball !== undefined
        ? unsupportedArchive(name, tarball, registry, resolution.integrity as string | undefined)
        : locator.startsWith("file:") || locator.startsWith("link:")
          ? unsupportedSource(name, locator)
          : null;
    if (reason !== null) refuseSource(name, tarball ?? locator, reason, PNPM, packageKey);
    const version = entry.version ?? locator;
    if (typeof version !== "string") throw malformed(PNPM, `packages[${packageKey}].version`);
    const field = `snapshots[${key}]`;
    instances.push({
      key,
      name,
      version,
      integrity: (resolution.integrity as string | undefined) ?? null,
      resolved: tarball ?? (locator.startsWith("file:") ? locator : null),
      dependencies: Object.freeze(
        edgesOf([snapshot.dependencies, snapshot.optionalDependencies], field, (member) => member),
      ),
      peerDependencies: stringRecord(
        entry.peerDependencies,
        PNPM,
        `packages[${packageKey}].peerDependencies`,
      ),
      dev: false,
      optional: snapshot.optional === true,
      bundled: false,
      hasInstallScript: null,
      os: stringList(entry.os, PNPM, `packages[${packageKey}].os`),
      cpu: stringList(entry.cpu, PNPM, `packages[${packageKey}].cpu`),
      libc: stringList(entry.libc, PNPM, `packages[${packageKey}].libc`),
    });
  }
  // pnpm v9 records no dev flag: an instance is dev when no production root reaches it.
  const byKey = new Map(instances.map((instance) => [instance.key, instance]));
  const reached = new Set<string>();
  const pending = Object.values(production);
  for (let key = pending.pop(); key !== undefined; key = pending.pop()) {
    if (reached.has(key)) continue;
    reached.add(key);
    pending.push(...Object.values(byKey.get(key)!.dependencies));
  }
  return Object.freeze({
    manager: "pnpm",
    fileName: PNPM,
    root: Object.freeze(
      Object.fromEntries(Object.entries(root).sort(([left], [right]) => order(left, right))),
    ),
    instances: freezeInstances(
      instances.map((instance) => ({ ...instance, dev: !reached.has(instance.key) })),
    ),
    patches: Object.freeze(Object.keys(parsed.patchedDependencies ?? {}).sort(order)),
  });
}
