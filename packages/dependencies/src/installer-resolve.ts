/**
 * The Karst installer's resolution: a new `package-lock.json` v3 from
 * `package.json` and the current lockfile. Every locked entry that still satisfies its range is
 * kept; only missing edges, the added package and the packages `update` names are resolved, from
 * abbreviated registry metadata fetched breadth-first with every request in flight. Placement
 * follows npm: each package as high in `node_modules` as it can go without changing what another
 * package resolves, nested under its dependent when an incompatible version holds the slot.
 * Overrides apply as npm applies them; one that holds a direct dependency at another spec is
 * refused (KST_OVERRIDE_CONFLICTS_DIRECT_DEPENDENCY), as npm refuses it. A version outside an edge's range is substituted in two
 * cases only, each with a coded warning: a release package's copy for a peer edge (KST_PEER_EXCLUDES_RELEASE_VERSION), and
 * a closure pin's version for an edge its rule holds (KST_RELEASE_PIN_OUTSIDE_RANGE).
 */
// oxlint-disable-next-line typescript/triple-slash-reference -- semver.d.ts is a script declaring the ambient "semver" module; consumers compiling this source need the reference
/// <reference path="./semver.d.ts" />
import semver from "semver";

import {
  closurePinOutsideRange,
  DependencyRefusal,
  noSatisfyingVersion,
  overrideConflictsWithDirectDependency,
  packageNotFound,
  peerConflict,
  registryUnavailable,
  releasePeerOutsideRange,
  unsupportedArchiveEntry,
  unsupportedDependencyFile,
  unsupportedDependencySource,
  type DependencyDiagnostic,
} from "./diagnostics.js";
import { joinPath, type FileStore } from "./files.js";
import { checkIntegrity, gunzip, untar, type ReleasePatch } from "./installer-archive.js";
import {
  fetchOf,
  installFrozen,
  registryOf,
  type FrozenInstallInput,
  type FrozenInstallResult,
  type RegistryAccess,
} from "./installer-frozen.js";
import { parseLockfile, parseProjectManifest } from "./lockfile.js";
import { isTarballUrl, unsupportedSource } from "./specifier.js";
import { npmClosurePinOverrides, releasePackageNames, type ReleasePackages } from "./release.js";

/** A release-owned dependency a package does not declare (pnpm `packageExtensions`), such as PGlite's `ws`. */
export interface PackageExtension {
  readonly name: string;
  readonly version: string;
  readonly optionalDependencies: Readonly<Record<string, string>>;
}

/** What the running release fixes: its packages and pins, patches and package extensions. */
export interface ReleasePolicy extends ReleasePackages {
  readonly patches: readonly ReleasePatch[];
  readonly extensions: readonly PackageExtension[];
}

/** The dependency operations (add, remove, update); without a change, resolution only completes the lockfile. */
export type DependencyChange =
  | { readonly kind: "add"; readonly name: string; readonly range?: string; readonly dev?: boolean }
  | { readonly kind: "remove"; readonly name: string }
  | { readonly kind: "update"; readonly names?: readonly string[] };

export interface ResolveInput extends RegistryAccess {
  /** The root `package.json` bytes. */
  readonly manifest: Uint8Array;
  /** The current `package-lock.json` bytes, or null for a project without one. */
  readonly lockfile: Uint8Array | null;
  readonly change?: DependencyChange;
  readonly release: ReleasePolicy;
  /** The project root and its files: a `file:` dependency's archive is read there. */
  readonly root?: string;
  readonly files?: FileStore;
}

export interface ResolveResult {
  /** `package.json` after the change (the input bytes when it changes nothing). */
  readonly manifest: Uint8Array;
  readonly lockfile: Uint8Array;
  /** KST_PEER_EXCLUDES_RELEASE_VERSION peer-range and KST_RELEASE_PIN_OUTSIDE_RANGE closure-pin warnings of the result's packages. */
  readonly warnings: readonly DependencyDiagnostic[];
}

type Json = Record<string, unknown>;
type EdgeType = "prod" | "dev" | "optional" | "peer" | "peerOptional";

interface Edge {
  readonly name: string;
  readonly spec: string;
  readonly type: EdgeType;
}

interface Rule {
  readonly name: string;
  readonly keySpec: string;
  readonly value: string | null;
  readonly children: readonly Rule[];
}

interface Scope {
  readonly rules: readonly Rule[];
  readonly parent: Scope | null;
}

interface Node {
  readonly location: string;
  readonly name: string;
  readonly version: string;
  /** The lock row without the dependency flags, which are recomputed. */
  readonly row: Json;
  /** The override scope, fixed when the node is first reached. */
  scope: Scope | null;
}

interface Link {
  target: string;
  readonly spec: string;
  readonly type: EdgeType;
  /** The directory the lookup starts from: the dependent, or its parent for a peer. */
  readonly from: string;
}

interface Packument {
  readonly tags: Readonly<Record<string, string>>;
  readonly versions: Readonly<Record<string, Json>>;
}

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const strings = (value: unknown): Record<string, string> =>
  isRecord(value) ? (value as Record<string, string>) : {};
const LOOSE = { loose: true } as const;
const CORGI = "application/vnd.npm.install-v1+json";
const FLAGS = ["dev", "optional", "devOptional", "peer"] as const;
const NOT_FOUND = Symbol("not-found");
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const isPeer = (type: EdgeType) => type === "peer" || type === "peerOptional";
const nameAt = (location: string) =>
  location.slice(location.lastIndexOf("node_modules/") + "node_modules/".length);
const parentOf = (location: string) => {
  const index = location.lastIndexOf("/node_modules/");
  return index < 0 ? "" : location.slice(0, index);
};
const slotOf = (directory: string, name: string) =>
  directory === "" ? `node_modules/${name}` : `${directory}/node_modules/${name}`;
/** Whether `location` is the node at `directory` or inside its `node_modules`. */
const within = (location: string, directory: string) =>
  directory === "" || location === directory || location.startsWith(`${directory}/node_modules/`);

const isTag = (spec: string) =>
  semver.validRange(spec, LOOSE) === null && /^[A-Za-z][\w.-]*$/u.test(spec);
const anyVersion = (spec: string) => spec === "" || spec === "*" || spec === "latest";

function satisfies(version: string, spec: string): boolean {
  if (anyVersion(spec) || isTag(spec)) return true;
  return semver.validRange(spec, LOOSE) !== null && semver.satisfies(version, spec, LOOSE);
}

function intersects(spec: string, keySpec: string): boolean {
  try {
    return semver.intersects(spec === "" ? "*" : spec, keySpec, LOOSE);
  } catch {
    return false;
  }
}

const malformedOverrides = () =>
  new DependencyRefusal(
    unsupportedDependencyFile("package.json", "manifest-malformed", "overrides"),
  );

// ---------------------------------------------------------------------------------------------
// npm `overrides`

function splitKey(key: string): [string, string] {
  const at = key.indexOf("@", 1);
  return at < 0 ? [key, "*"] : [key.slice(0, at), key.slice(at + 1) || "*"];
}

function parseRules(value: unknown, rootSpecs: Readonly<Record<string, string>>): Rule[] {
  if (!isRecord(value)) throw malformedOverrides();
  const reference = (spec: string) => {
    if (!spec.startsWith("$")) return spec;
    const target = rootSpecs[spec.slice(1)];
    if (target === undefined) throw malformedOverrides();
    return target;
  };
  return Object.entries(value)
    .filter(([key]) => key !== ".")
    .map(([key, member]) => {
      const [name, keySpec] = splitKey(key);
      if (typeof member === "string")
        return { name, keySpec, value: reference(member), children: [] };
      if (!isRecord(member)) throw malformedOverrides();
      const self = member["."];
      if (self !== undefined && typeof self !== "string") throw malformedOverrides();
      return {
        name,
        keySpec,
        value: self === undefined ? null : reference(self),
        children: parseRules(member, rootSpecs),
      };
    });
}

/**
 * The rule overriding an edge: the innermost rule naming it whose key range meets the edge's, in
 * key order. A `*` value keeps the edge's own spec, as in npm.
 */
function overrideOf(
  scope: Scope | null,
  name: string,
  spec: string,
): (Rule & { readonly value: string }) | null {
  for (let at = scope; at !== null; at = at.parent) {
    for (const rule of at.rules) {
      if (
        rule.name === name &&
        rule.value !== null &&
        (rule.keySpec === "*" || intersects(spec, rule.keySpec))
      )
        return rule.value === "*" ? null : (rule as Rule & { readonly value: string });
    }
  }
  return null;
}

/** A node's scope: its rule's children when a rule with children names it at its version. */
function scopeOf(parent: Scope | null, name: string, version: string): Scope | null {
  for (let at = parent; at !== null; at = at.parent) {
    for (const rule of at.rules) {
      if (
        rule.name === name &&
        rule.children.length > 0 &&
        (rule.keySpec === "*" || semver.satisfies(version, rule.keySpec, LOOSE))
      ) {
        return { rules: rule.children, parent };
      }
    }
  }
  return parent;
}

/** The release's closure pins as the top-level rules `karst create` writes, ahead of the project's. */
function pinRules(release: ReleasePackages): Rule[] {
  return parseRules(npmClosurePinOverrides(release.pins), {});
}

// ---------------------------------------------------------------------------------------------
// Registry metadata

class Registry {
  readonly #documents = new Map<string, Promise<Packument>>();

  constructor(
    readonly base: string,
    readonly fetch: typeof globalThis.fetch,
  ) {}

  /** The package's abbreviated metadata; one request per name, started on first use. */
  get(name: string): Promise<Packument> {
    let document = this.#documents.get(name);
    if (document === undefined) {
      document = this.#load(name);
      document.catch(() => undefined);
      this.#documents.set(name, document);
    }
    return document;
  }

  async #load(name: string): Promise<Packument> {
    const url = `${this.base}${name.replace("/", "%2f")}`;
    let response: Response;
    try {
      response = await this.fetch(url, { headers: { accept: CORGI } });
    } catch {
      throw new DependencyRefusal(registryUnavailable(name, url, "network", null));
    }
    if (response.status === 404) throw NOT_FOUND;
    if (!response.ok)
      throw new DependencyRefusal(registryUnavailable(name, url, "status", response.status));
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new DependencyRefusal(registryUnavailable(name, url, "malformed", null));
    }
    if (!isRecord(body) || !isRecord(body.versions))
      throw new DependencyRefusal(registryUnavailable(name, url, "malformed", null));
    return { tags: strings(body["dist-tags"]), versions: body.versions as Record<string, Json> };
  }

  async require(name: string, range: string, requiredBy: string): Promise<Packument> {
    return this.get(name).catch((error: unknown) => {
      throw error === NOT_FOUND
        ? new DependencyRefusal(packageNotFound(name, range, requiredBy))
        : error;
    });
  }
}

/** The highest version satisfying `spec`; a dist-tag names its version. */
function pick(document: Packument, spec: string): string | null {
  if (anyVersion(spec))
    return document.tags.latest ?? semver.maxSatisfying(Object.keys(document.versions), "*", LOOSE);
  if (isTag(spec)) return document.tags[spec] ?? null;
  return semver.maxSatisfying(Object.keys(document.versions), spec, LOOSE);
}

const hexToBase64 = (hex: string) =>
  btoa(String.fromCharCode(...(hex.match(/../gu) ?? []).map((pair) => Number.parseInt(pair, 16))));

/** Metadata fields npm records in a lock row (arborist `pkgMetaKeys`), in no particular order. */
const META_KEYS = [
  "dependencies",
  "optionalDependencies",
  "peerDependencies",
  "peerDependenciesMeta",
  "bin",
  "engines",
  "os",
  "cpu",
  "libc",
  "funding",
  "license",
  "hasInstallScript",
  "deprecated",
] as const;

/** The archive URL and integrity of one version's abbreviated metadata. */
function distOf(
  name: string,
  manifest: Json,
  registry: string,
): { resolved: string; integrity: string } {
  const dist = isRecord(manifest.dist) ? manifest.dist : {};
  const integrity =
    typeof dist.integrity === "string"
      ? dist.integrity
      : typeof dist.shasum === "string" && /^[0-9a-f]{40}$/u.test(dist.shasum)
        ? `sha1-${hexToBase64(dist.shasum)}`
        : null;
  if (typeof dist.tarball !== "string" || integrity === null) {
    throw new DependencyRefusal(
      registryUnavailable(name, `${registry}${name.replace("/", "%2f")}`, "malformed", null),
    );
  }
  return { resolved: dist.tarball, integrity };
}

/** A lock row from a version's manifest (registry metadata or an archive's `package.json`), with the release's extension applied. */
function rowOf(
  name: string,
  version: string,
  manifest: Json,
  { resolved, integrity }: { resolved: string; integrity: string },
  extensions: readonly PackageExtension[],
): Json {
  const row: Json = { version, resolved, integrity };
  for (const key of META_KEYS) {
    let value = manifest[key];
    if (key === "bin" && typeof value === "string")
      value = { [name.slice(name.lastIndexOf("/") + 1)]: value };
    if (key === "funding") {
      const normal = (entry: unknown) => (typeof entry === "string" ? { url: entry } : entry);
      value = Array.isArray(value) ? value.map(normal) : normal(value);
    }
    if ((key === "os" || key === "cpu" || key === "libc") && typeof value === "string")
      value = [value];
    if (value === undefined || value === null || value === false || value === "") continue;
    if (isRecord(value) && Object.keys(value).length === 0) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    row[key] = value;
  }
  const extension = extensions.find(
    (candidate) => candidate.name === name && candidate.version === version,
  );
  if (extension !== undefined)
    row.optionalDependencies = {
      ...strings(row.optionalDependencies),
      ...extension.optionalDependencies,
    };
  const optional = strings(row.optionalDependencies);
  if (isRecord(row.dependencies)) {
    const dependencies = Object.fromEntries(
      Object.entries(strings(row.dependencies)).filter(([dependency]) => !(dependency in optional)),
    );
    if (Object.keys(dependencies).length === 0) delete row.dependencies;
    else row.dependencies = dependencies;
  }
  return row;
}

/** Whether a specifier names one archive (`file:` or an `https:` tarball) rather than a range. */
const isArchiveSpec = (spec: string) => spec.startsWith("file:") || isTarballUrl(spec);

/** The bytes of an archive specifier: a `file:` archive in the project folder, or a fetched `https:` tarball. */
async function readArchive(
  name: string,
  spec: string,
  input: ResolveInput,
  fetchArchive: typeof globalThis.fetch,
): Promise<Uint8Array> {
  if (spec.startsWith("file:")) {
    try {
      if (input.files === undefined || input.root === undefined)
        throw new Error("no project files");
      return await input.files.readFile(joinPath(input.root, spec.slice("file:".length)));
    } catch {
      throw new DependencyRefusal(registryUnavailable(name, spec, "missing-file", null));
    }
  }
  let response: Response;
  try {
    response = await fetchArchive(spec);
  } catch {
    throw new DependencyRefusal(registryUnavailable(name, spec, "network", null));
  }
  if (!response.ok)
    throw new DependencyRefusal(registryUnavailable(name, spec, "status", response.status));
  try {
    return new Uint8Array(await response.arrayBuffer());
  } catch {
    throw new DependencyRefusal(registryUnavailable(name, spec, "network", null));
  }
}

/**
 * The lock row of an archive dependency (a `file:` archive such as the release's `karst`, or an
 * `https:` tarball), as npm writes it: the archive's `package.json` fields, `resolved` the
 * specifier and the archive's sha512, which the frozen install checks the archive against.
 */
async function archiveRow(
  name: string,
  spec: string,
  input: ResolveInput,
  requiredBy: string,
  extensions: readonly PackageExtension[],
  fetchArchive: typeof globalThis.fetch,
): Promise<{ version: string; row: Json }> {
  const archive = await readArchive(name, spec, input, fetchArchive);
  const tar = await gunzip(archive);
  if (tar === null) throw new DependencyRefusal(unsupportedArchiveEntry(name, "", "", "format"));
  const file = untar(tar, name, "").find((entry) => entry.path === "package.json");
  let manifest: unknown;
  try {
    manifest = JSON.parse(decoder.decode(file?.bytes));
  } catch {
    manifest = undefined;
  }
  if (!isRecord(manifest) || typeof manifest.version !== "string") {
    throw new DependencyRefusal(registryUnavailable(name, spec, "malformed", null));
  }
  if (manifest.name !== name) throw new DependencyRefusal(packageNotFound(name, spec, requiredBy));
  const scripts = strings(manifest.scripts);
  const withScripts = ["preinstall", "install", "postinstall"].some(
    (script) => scripts[script] !== undefined,
  )
    ? { ...manifest, hasInstallScript: true }
    : manifest;
  const { actual } = await checkIntegrity(archive, null);
  return {
    version: manifest.version,
    row: rowOf(
      name,
      manifest.version,
      withScripts,
      { resolved: spec, integrity: actual },
      extensions,
    ),
  };
}

/** Edges of a row; later groups win, as in arborist: peer, prod, optional, then the root's dev. */
function edgesOf(row: Json, root: boolean): Edge[] {
  const edges = new Map<string, Edge>();
  const meta = isRecord(row.peerDependenciesMeta) ? row.peerDependenciesMeta : {};
  for (const [name, spec] of Object.entries(strings(row.peerDependencies))) {
    edges.set(name, {
      name,
      spec,
      type: isRecord(meta[name]) && meta[name].optional === true ? "peerOptional" : "peer",
    });
  }
  for (const [name, spec] of Object.entries(strings(row.dependencies)))
    edges.set(name, { name, spec, type: "prod" });
  for (const [name, spec] of Object.entries(strings(row.optionalDependencies)))
    edges.set(name, { name, spec, type: "optional" });
  if (root)
    for (const [name, spec] of Object.entries(strings(row.devDependencies)))
      edges.set(name, { name, spec, type: "dev" });
  return [...edges.values()].sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  );
}

// ---------------------------------------------------------------------------------------------
// Files

/** npm's lockfile key order (json-stringify-nice): scalars and arrays before objects, preferred keys first. */
const PREFERRED = [
  "name",
  "version",
  "lockfileVersion",
  "resolved",
  "integrity",
  "requires",
  "packages",
  "dependencies",
];

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([leftKey, leftValue], [rightKey, rightValue]) => {
        const leftObject = isRecord(leftValue);
        if (leftObject !== isRecord(rightValue)) return leftObject ? 1 : -1;
        const left = PREFERRED.indexOf(leftKey);
        const right = PREFERRED.indexOf(rightKey);
        if (left >= 0 || right >= 0) return left < 0 ? 1 : right < 0 ? -1 : left - right;
        return leftKey.localeCompare(rightKey, "en");
      })
      .map(([key, member]) => [key, sortKeys(member)]),
  );
}

const ROOT_KEYS = [
  "name",
  "version",
  "license",
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
  "peerDependenciesMeta",
  "bin",
  "engines",
  "funding",
  "os",
  "cpu",
] as const;

/** `packages[""]`: the manifest fields npm records for the root. */
function rootRow(manifest: Json): Json {
  const row: Json = {};
  for (const key of ROOT_KEYS) {
    const value = manifest[key];
    if (value !== undefined && !(isRecord(value) && Object.keys(value).length === 0))
      row[key] = value;
  }
  const scripts = strings(manifest.scripts);
  if (["preinstall", "install", "postinstall"].some((script) => scripts[script] !== undefined))
    row.hasInstallScript = true;
  return row;
}

const GROUPS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

/** `package.json` after `add` or `remove`, keeping the file's indentation; changed groups are sorted as npm saves them. */
function editManifest(
  source: string,
  manifest: Json,
  change: Exclude<DependencyChange, { kind: "update" }>,
  range: string | null,
): Uint8Array {
  const next: Json = { ...manifest };
  const target =
    change.kind === "add" ? (change.dev === true ? "devDependencies" : "dependencies") : null;
  for (const group of GROUPS) {
    if (change.kind === "add" && group === "peerDependencies") continue;
    const members = { ...strings(next[group]) };
    if (!(change.name in members) && group !== target) continue;
    delete members[change.name];
    if (group === target) members[change.name] = range!;
    next[group] = Object.fromEntries(
      Object.entries(members).sort(([left], [right]) => left.localeCompare(right, "en")),
    );
  }
  const indent = /^([ \t]+)"/mu.exec(source)?.[1] ?? "  ";
  return encoder.encode(
    `${JSON.stringify(next, null, indent)}${source.endsWith("\n") ? "\n" : ""}`,
  );
}

// ---------------------------------------------------------------------------------------------
// Resolution

export async function resolveLockfile(input: ResolveInput): Promise<ResolveResult> {
  const base = registryOf(input);
  const registry = new Registry(base, fetchOf(input));
  const releaseNames = releasePackageNames(input.release);
  const change = input.change;

  parseProjectManifest(input.manifest);
  const source = decoder.decode(input.manifest);
  let manifest = JSON.parse(source) as Json;
  let manifestBytes = input.manifest;
  if (change !== undefined && change.kind !== "update") {
    let range: string | null = null;
    if (change.kind === "add") {
      // Without a range, or with a dist-tag, npm saves `^<version>`.
      const tag = change.range === undefined ? "latest" : isTag(change.range) ? change.range : null;
      range = change.range ?? null;
      if (tag !== null) {
        const version = pick(await registry.require(change.name, tag, ""), tag);
        if (version === null)
          throw new DependencyRefusal(noSatisfyingVersion(change.name, tag, "", null));
        range = `^${version}`;
        // npm refuses a direct dependency a pin rule holds at another spec; it accepts the pin.
        const pin = input.release.pins.find((candidate) => candidate.dependency === change.name);
        if (change.range === undefined && pin !== undefined && intersects(range, `^${pin.version}`))
          range = pin.version;
      }
    }
    manifestBytes = editManifest(source, manifest, change, range);
    parseProjectManifest(manifestBytes);
    manifest = JSON.parse(decoder.decode(manifestBytes)) as Json;
  }

  const rootSpecs = Object.assign({}, ...GROUPS.map((group) => strings(manifest[group]))) as Record<
    string,
    string
  >;
  const pinned = new Set(pinRules(input.release));
  const rootScope: Scope = {
    rules: [
      ...pinned,
      ...(manifest.overrides === undefined ? [] : parseRules(manifest.overrides, rootSpecs)),
    ],
    parent: null,
  };
  const root: Node = {
    location: "",
    name: typeof manifest.name === "string" ? manifest.name : "",
    version: "",
    row: rootRow(manifest),
    scope: rootScope,
  };
  // npm refuses an override that changes a direct dependency's spec (arborist `assertRootOverrides`).
  for (const edge of edgesOf(root.row, true)) {
    const rule = overrideOf(rootScope, edge.name, edge.spec);
    if (rule !== null && rule.value !== edge.spec) {
      throw new DependencyRefusal(
        overrideConflictsWithDirectDependency(edge.name, edge.spec, rule.value),
      );
    }
  }

  const nodes = new Map<string, Node>();
  if (input.lockfile !== null) {
    parseLockfile({ "package-lock.json": input.lockfile }, { registry: base });
    const packages = (
      JSON.parse(decoder.decode(input.lockfile)) as { packages: Record<string, Json> }
    ).packages;
    for (const [location, row] of Object.entries(packages)) {
      if (location === "" || row.inBundle === true) continue;
      const kept = Object.fromEntries(
        Object.entries(row).filter(([key]) => !(FLAGS as readonly string[]).includes(key)),
      );
      nodes.set(location, {
        location,
        name: nameAt(location),
        version: row.version as string,
        row: kept,
        scope: null,
      });
    }
  }

  const links = new Map<string, Map<string, Link>>();
  const queued = new Set<string>([""]);
  const queue: string[] = [""];
  const warnings = new Map<string, DependencyDiagnostic>();
  const nodeAt = (location: string) => (location === "" ? root : nodes.get(location));

  const lookup = (from: string, name: string): Node | undefined => {
    for (let directory = from; ; directory = parentOf(directory)) {
      const found = nodes.get(slotOf(directory, name));
      if (found !== undefined) return found;
      if (directory === "") return undefined;
    }
  };
  const accepts = (node: Pick<Node, "version" | "row">, spec: string) =>
    isArchiveSpec(spec) ? node.row.resolved === spec : satisfies(node.version, spec);
  /** A peer on a release package takes the release's copy whatever its range. */
  const releasePeer = (edge: { type: EdgeType; name: string }) =>
    isPeer(edge.type) && releaseNames.has(edge.name);
  const releaseVersionOf = (name: string) =>
    input.release.packages[name] ??
    input.release.pins.find((pin) => pin.dependency === name)?.version ??
    input.release.pins.find((pin) => pin.parent === name)?.parentVersion;
  const requeue = (location: string) => {
    if (!links.has(location)) return;
    links.delete(location);
    queue.push(location);
  };
  const removeTree = (location: string) => {
    for (const key of [...nodes.keys()]) {
      if (!within(key, location)) continue;
      nodes.delete(key);
      links.delete(key);
      queued.delete(key);
    }
    for (const [owner, edges] of links) {
      if ([...edges.values()].some((link) => within(link.target, location))) requeue(owner);
    }
  };
  /**
   * Edges as the node's scope overrides them, with the lookup start of each (a peer resolves from
   * the dependent's parent), and the declared range a closure pin overrides (`pinned`).
   */
  const resolvedEdges = (node: Node) =>
    edgesOf(node.row, node === root).map((edge) => {
      const rule = overrideOf(node.scope, edge.name, edge.spec);
      return {
        ...edge,
        spec: rule?.value ?? edge.spec,
        pinned: rule !== null && pinned.has(rule) ? edge.spec : null,
        from: isPeer(edge.type) && node !== root ? parentOf(node.location) : node.location,
      };
    });
  /** Starts the metadata requests a node's processing will need. */
  const prefetch = (node: Node) => {
    for (const edge of resolvedEdges(node)) {
      if (
        edge.type === "peerOptional" ||
        unsupportedSource(edge.name, edge.spec) !== null ||
        isArchiveSpec(edge.spec)
      )
        continue;
      const found = lookup(edge.from, edge.name);
      if (found !== undefined && (accepts(found, edge.spec) || isPeer(edge.type))) continue;
      void registry.get(edge.name).catch(() => undefined);
    }
  };
  const reach = (node: Node, parent: Node) => {
    node.scope ??= scopeOf(parent.scope, node.name, node.version);
    if (queued.has(node.location)) return;
    queued.add(node.location);
    queue.push(node.location);
    prefetch(node);
  };
  /** Whether a node placed at `directory` would hide another dependent's satisfying target. */
  const shadows = (directory: string, name: string, version: string) => {
    for (const edges of links.values()) {
      const link = edges.get(name);
      if (
        link !== undefined &&
        within(link.from, directory) &&
        !within(link.target, directory) &&
        !satisfies(version, link.spec)
      ) {
        return true;
      }
    }
    return false;
  };
  /**
   * Places a new node as high as it goes from `from` without hiding another dependent's target.
   * When `from`'s own slot holds an incompatible copy (only a dependent's own slot: a peer's slot
   * is free, or the peer was refused), the copy is replaced and its dependents re-resolve.
   */
  const place = (from: string, name: string, version: string, row: Json, dependent: Node): Node => {
    let chosen: string | null = null;
    for (let directory = from; ; directory = parentOf(directory)) {
      if (nodes.has(slotOf(directory, name))) break;
      if (chosen !== null && shadows(directory, name, version)) break;
      chosen = directory;
      if (directory === "") break;
    }
    const directory = chosen ?? from;
    const location = slotOf(directory, name);
    if (nodes.has(location)) removeTree(location);
    const node: Node = {
      location,
      name,
      version,
      row,
      scope: scopeOf(dependent.scope, name, version),
    };
    nodes.set(location, node);
    for (const [owner, edges] of links) {
      const link = edges.get(name);
      if (link === undefined || !within(link.from, directory) || within(link.target, directory))
        continue;
      if (satisfies(version, link.spec)) link.target = location;
      else requeue(owner);
    }
    return node;
  };
  /** The version and lock row an edge resolves to; `fixed` is a release package's version. */
  const choose = async (
    edge: Edge,
    requiredBy: string,
    fixed: string | undefined,
  ): Promise<{ version: string; row: Json }> => {
    if (isArchiveSpec(edge.spec))
      return archiveRow(
        edge.name,
        edge.spec,
        input,
        requiredBy,
        input.release.extensions,
        registry.fetch,
      );
    const document = await registry.require(edge.name, edge.spec, requiredBy);
    const version = fixed ?? pick(document, edge.spec);
    if (version === null || !isRecord(document.versions[version])) {
      throw new DependencyRefusal(
        noSatisfyingVersion(
          edge.name,
          fixed ?? edge.spec,
          requiredBy,
          document.tags.latest ?? null,
        ),
      );
    }
    const manifest = document.versions[version]!;
    return {
      version,
      row: rowOf(
        edge.name,
        version,
        manifest,
        distOf(edge.name, manifest, base),
        input.release.extensions,
      ),
    };
  };
  /**
   * Places a new node's absent required peers beside it at once, as npm places a peer set, so a
   * later dependent with an incompatible range nests its own copy instead of taking the slot.
   */
  const placePeers = async (node: Node): Promise<void> => {
    for (const edge of resolvedEdges(node)) {
      if (
        edge.type !== "peer" ||
        unsupportedSource(edge.name, edge.spec) !== null ||
        lookup(edge.from, edge.name) !== undefined
      )
        continue;
      const chosen = await choose(
        edge,
        node.location,
        releasePeer(edge) ? releaseVersionOf(edge.name) : undefined,
      );
      await placePeers(place(edge.from, edge.name, chosen.version, chosen.row, node));
    }
  };
  /**
   * npm's replacement of a shared copy a peer edge excludes (arborist `canReplaceWith`): the version
   * the edge resolves to takes the copy's slot when every dependent linked to the copy accepts it.
   * The copy goes with what only it reached (arborist `gatherDepSet`), so none of that holds a slot
   * the replacement's own dependencies need. Null when a dependent refuses the replacement.
   */
  const replacePeer = async (found: Node, edge: Edge, dependent: Node): Promise<Node | null> => {
    if (within(dependent.location, found.location)) return null;
    const chosen = await choose(edge, dependent.location, undefined);
    const dropped = [found.location];
    const isDropped = (location: string) => dropped.some((at) => within(location, at));
    for (let index = 0; index < dropped.length; index++) {
      for (const [owner, edges] of links) {
        if (!within(owner, dropped[index]!)) continue;
        for (const { target } of edges.values()) {
          if (isDropped(target)) continue;
          const shared = [...links].some(
            ([other, otherEdges]) =>
              !isDropped(other) && [...otherEdges.values()].some((link) => link.target === target),
          );
          if (!shared) dropped.push(target);
        }
      }
    }
    if (isDropped(dependent.location)) return null;
    for (const [owner, edges] of links) {
      const link = edges.get(found.name);
      if (link?.target === found.location && !isDropped(owner) && !accepts(chosen, link.spec))
        return null;
    }
    for (const location of dropped) if (nodes.has(location)) removeTree(location);
    const replacement: Node = {
      location: found.location,
      name: found.name,
      version: chosen.version,
      row: chosen.row,
      scope: scopeOf(dependent.scope, found.name, chosen.version),
    };
    nodes.set(replacement.location, replacement);
    await placePeers(replacement);
    return replacement;
  };

  if (change?.kind === "update") {
    const names =
      change.names === undefined
        ? new Set(
            [...nodes.values()].map((node) => node.name).filter((name) => !releaseNames.has(name)),
          )
        : new Set(change.names);
    for (const node of [...nodes.values()])
      if (names.has(node.name) && nodes.has(node.location)) removeTree(node.location);
  }
  // Kept entries the root no longer reaches through satisfied edges hold no slot.
  const reachable = new Set<string>();
  for (const pending = [root]; pending.length > 0;) {
    const node = pending.pop()!;
    for (const edge of resolvedEdges(node)) {
      const found = lookup(edge.from, edge.name);
      if (
        found === undefined ||
        reachable.has(found.location) ||
        !(accepts(found, edge.spec) || releasePeer(edge))
      )
        continue;
      found.scope ??= scopeOf(node.scope, found.name, found.version);
      reachable.add(found.location);
      pending.push(found);
    }
  }
  for (const location of [...nodes.keys()]) if (!reachable.has(location)) nodes.delete(location);
  const refresh = change?.kind === "add" ? change.name : null;

  prefetch(root);
  for (let index = 0; index < queue.length; index++) {
    const node = nodeAt(queue[index]!);
    if (node === undefined || links.has(node.location)) continue;
    const edges = new Map<string, Link>();
    links.set(node.location, edges);
    for (const edge of resolvedEdges(node)) {
      const reason = unsupportedSource(edge.name, edge.spec);
      if (reason !== null) {
        if (edge.type === "optional" || edge.type === "peerOptional") continue;
        throw new DependencyRefusal(
          unsupportedDependencySource(
            edge.name,
            edge.spec,
            reason,
            "package-lock.json",
            node.location || 'packages[""]',
          ),
        );
      }
      if (edge.pinned !== null && !satisfies(edge.spec, edge.pinned)) {
        warnings.set(
          `${node.location}\0${edge.name}\0pin`,
          closurePinOutsideRange(node.name, node.location, edge.name, edge.pinned, edge.spec),
        );
      }
      const link = (target: Node) => {
        edges.set(edge.name, {
          target: target.location,
          spec: edge.spec,
          type: edge.type,
          from: edge.from,
        });
        reach(target, node);
      };
      const found = lookup(edge.from, edge.name);
      const forced = node === root && edge.name === refresh;
      if (found !== undefined && !forced) {
        if (accepts(found, edge.spec)) {
          link(found);
          continue;
        }
        if (releasePeer(edge)) {
          warnings.set(
            `${node.location}\0${edge.name}`,
            releasePeerOutsideRange(node.name, node.location, edge.name, edge.spec, found.version),
          );
          link(found);
          continue;
        }
        // A peer is shared with the dependent's siblings: never a private copy. npm replaces the
        // shared copy when every dependent of it accepts the peer's version, else refuses (ERESOLVE).
        if (isPeer(edge.type)) {
          const replacement = await replacePeer(found, edge, node);
          if (replacement !== null) {
            link(replacement);
            continue;
          }
          throw new DependencyRefusal(
            peerConflict(
              node.name,
              node.location,
              edge.name,
              edge.spec,
              found.version,
              found.location,
            ),
          );
        }
      }
      if (edge.type === "peerOptional") continue;
      let chosen: { version: string; row: Json };
      try {
        chosen = await choose(
          edge,
          node.location,
          releasePeer(edge) ? releaseVersionOf(edge.name) : undefined,
        );
      } catch (error) {
        const code = error instanceof DependencyRefusal ? error.diagnostic.code : null;
        if (
          edge.type === "optional" &&
          (code === "KST_PACKAGE_NOT_FOUND" || code === "KST_NO_VERSION_SATISFIES_RANGE")
        )
          continue;
        throw error;
      }
      // `add` of a package already at the version and archive it resolves to keeps the entry.
      if (
        forced &&
        found?.version === chosen.version &&
        found.row.resolved === chosen.row.resolved
      ) {
        link(found);
        continue;
      }
      const placed = place(edge.from, edge.name, chosen.version, chosen.row, node);
      await placePeers(placed);
      link(placed);
    }
    edges.forEach((value, key) => {
      if (!nodes.has(value.target)) edges.delete(key);
    });
  }

  // Keep what the root reaches, then derive npm's dependency flags (arborist calc-dep-flags).
  const flags = new Map<string, Record<(typeof FLAGS)[number], boolean>>();
  const reached = [""];
  for (let index = 0; index < reached.length; index++) {
    for (const link of links.get(reached[index]!)?.values() ?? []) {
      if (flags.has(link.target)) continue;
      flags.set(link.target, { dev: true, optional: true, devOptional: true, peer: true });
      reached.push(link.target);
    }
  }
  const pending = [""];
  for (let location = pending.pop(); location !== undefined; location = pending.pop()) {
    const from =
      location === ""
        ? { dev: false, optional: false, devOptional: false, peer: false }
        : flags.get(location)!;
    for (const link of links.get(location)?.values() ?? []) {
      const to = flags.get(link.target)!;
      const dev = link.type === "dev";
      const optional = link.type === "optional" || link.type === "peerOptional";
      const unsetDevOptional =
        !from.devOptional && !from.dev && !from.optional && !dev && !optional;
      const next = {
        dev: to.dev && !(unsetDevOptional || (!from.dev && !dev)),
        optional: to.optional && !(unsetDevOptional || (!from.optional && !optional)),
        devOptional: to.devOptional && !unsetDevOptional,
        peer: to.peer && !(!from.peer && !isPeer(link.type)),
      };
      if (FLAGS.some((flag) => next[flag] !== to[flag])) {
        flags.set(link.target, next);
        pending.push(link.target);
      }
    }
  }

  const packages: Json = { "": root.row };
  for (const [location, flag] of flags) {
    const row: Json = { ...nodes.get(location)!.row };
    if (flag.dev) row.dev = true;
    if (flag.optional) row.optional = true;
    if (flag.devOptional && !flag.dev && !flag.optional) row.devOptional = true;
    if (flag.peer) row.peer = true;
    packages[location] = row;
  }
  const lock: Json = {
    ...(typeof manifest.name === "string" ? { name: manifest.name } : {}),
    ...(typeof manifest.version === "string" ? { version: manifest.version } : {}),
    lockfileVersion: 3,
    requires: true,
    packages,
  };
  const lockfile = encoder.encode(`${JSON.stringify(sortKeys(lock), null, 2)}\n`);
  parseLockfile({ "package-lock.json": lockfile }, { registry: base });
  return Object.freeze({
    manifest: manifestBytes,
    lockfile,
    // A warning of a node the final tree no longer holds is dropped.
    warnings: Object.freeze(
      [...warnings]
        .filter(([key]) => {
          const location = key.slice(0, key.indexOf("\0"));
          return location === "" || flags.has(location);
        })
        .map(([, warning]) => warning),
    ),
  });
}

export type ChangeInput = ResolveInput &
  Omit<FrozenInstallInput, "lockfile" | "previous" | "patches">;

export interface ChangeResult extends ResolveResult {
  readonly install: FrozenInstallResult;
}

/**
 * Resolution followed by its install: writes `package.json` (when the change edits it) and
 * `package-lock.json` at the root before the frozen install against the current lockfile. A
 * failed install leaves the new dependency files written; the dependency transaction
 * writes the kept bytes back and recovers with a frozen install whose `previous` is the candidate.
 */
export async function changeDependencies(input: ChangeInput): Promise<ChangeResult> {
  const resolved = await resolveLockfile(input);
  if (resolved.manifest !== input.manifest)
    await input.files.writeFile(joinPath(input.root, "package.json"), resolved.manifest);
  await input.files.writeFile(joinPath(input.root, "package-lock.json"), resolved.lockfile);
  const install = await installFrozen({
    ...input,
    lockfile: resolved.lockfile,
    previous: input.lockfile,
    patches: input.release.patches,
  });
  return Object.freeze({ ...resolved, install });
}
