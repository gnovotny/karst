/**
 * Starters: the project sources a new project begins with, which `karst create` writes and the
 * history-sourced opening builds from. Each is a directory `<name>/` under a starter directory the
 * caller names (the release's `starters/` or, from source, this package's `starters/`) holding
 * `src/`, and optionally `starter.json` (its title, description, packages and configuration) and
 * `public/` (its assets). The theme they import carries its Solid UI attribution in the catalog notice.
 */

import { sha256Hex } from "@karst/crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export interface StarterFile {
  /** Project-relative POSIX path under `src/`. */
  readonly path: string;
  readonly content: string;
}

/** A starter asset: a `public/` file of any bytes; project admission decides its type. */
export interface StarterAsset {
  /** Project-relative POSIX path under `public/`. */
  readonly path: string;
  readonly bytes: Uint8Array;
}

/** The configuration a starter's `starter.json` sets: only `execution`, merged into the project's. */
export interface StarterConfiguration {
  readonly execution?: Readonly<Record<string, unknown>>;
}

/** A starter's `routing` configuration: file pages under `src/routes`. */
export interface StarterRouting {
  readonly directory: "src/routes";
  readonly pages: "files";
}

export interface Starter {
  readonly name: string;
  /** In bytewise path order. */
  readonly files: readonly StarterFile[];
  /** The project's `routing` configuration; null when the starter configures none. */
  readonly routing: StarterRouting | null;
  /**
   * The packages `starter.json` declares, by name in code-unit order: an exact version or an
   * `https:` tarball URL. Empty without `starter.json`.
   */
  readonly dependencies: Readonly<Record<string, string>>;
  /** The configuration `starter.json` sets; empty without it. */
  readonly configuration: StarterConfiguration;
  /** The `public/` files, in bytewise path order. */
  readonly assets: readonly StarterAsset[];
  /**
   * What karstbox's picker shows for it, from `starter.json`; neither is content. Every offered
   * starter has both (`ensureStarterBundle` refuses one without).
   */
  readonly title?: string;
  readonly description?: string;
}

/** What a starter's content hash covers and its opening carries: everything but its name, title and description. */
export type StarterContent = Pick<
  Starter,
  "files" | "routing" | "dependencies" | "configuration" | "assets"
>;

/**
 * Identity of a starter's content: its routing, its sources' paths and text, its manifest and its
 * assets' paths and bytes, whatever the starter is named.
 */
export type StarterContentHash = `sha256:${string}`;

export const STARTER_NAME = /^[a-z0-9][a-z0-9-]*$/u;
/** The starter `karst create` selects without `--example`, and dogfood's starter picker preselects. */
export const DEFAULT_STARTER = "empty";
/** The starter whose untouched project shows nothing: its home page is an empty `<main>`. */
export const EMPTY_PAGE_STARTER = "empty";
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".css"] as const;
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
/** A starter's manifest, beside its `src/`. */
const STARTER_MANIFEST = "starter.json";
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;

/** Where `karst create` records a project's starter, relative to the project root; Reset writes this starter again. */
export const STARTER_RECORD_PATH = ".karst/starter.json";
export const STARTER_RECORD_SCHEMA = "karst.starter.v1";

/** The inputs a starter's files are generated from; Reset regenerates them from it. */
export interface StarterRecord {
  readonly schema: typeof STARTER_RECORD_SCHEMA;
  readonly starter: string;
  readonly nativeFilesystem: boolean;
}

/**
 * Owns a starter record's text: exactly the three keys, a starter `starters` holds (default
 * {@link startersDirectory}).
 */
export function parseStarterRecord(
  text: string,
  starters: string = startersDirectory(),
): StarterRecord {
  const value = JSON.parse(text) as unknown;
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("starter record is not an object");
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (
    keys.join(",") !== "nativeFilesystem,schema,starter" ||
    record.schema !== STARTER_RECORD_SCHEMA ||
    typeof record.starter !== "string" ||
    typeof record.nativeFilesystem !== "boolean" ||
    !starterNames(starters).includes(record.starter)
  ) {
    throw new TypeError("starter record is not a karst.starter.v1 record of a known starter");
  }
  return Object.freeze({
    schema: STARTER_RECORD_SCHEMA,
    starter: record.starter,
    nativeFilesystem: record.nativeFilesystem,
  });
}

/**
 * The starter files that hold nothing authored, by starter: a page fill at the URL of one still
 * byte-identical to the starter's replaces it. The empty starter's home page is an empty `<main>`.
 */
const STARTER_PLACEHOLDERS: Readonly<Record<string, readonly string[]>> = {
  empty: ["src/routes/index.tsx"],
};

/** The schema of a history-sourced project's `.karst/opening.json`. */
export const PROJECT_OPENING_SCHEMA = "karst.opening.v4";

const FILE_PAGES: StarterRouting = Object.freeze({ directory: "src/routes", pages: "files" });
/** The starters that are file-pages projects; every other starter configures no routing. */
const FILE_PAGES_STARTERS: ReadonlySet<string> = new Set(["empty"]);

/** The `routing` configuration of the starter named `name`. */
function starterRouting(name: string): StarterRouting | null {
  return FILE_PAGES_STARTERS.has(name) ? FILE_PAGES : null;
}

/**
 * A starter source path: `src/` and POSIX segments, ending in a starter source extension. It
 * also excludes what the saved-workspace roster excludes (`isSelectedSavedProjectSourcePathV2`,
 * not imported to keep this module free of authoring), so every starter file opens as source.
 */
export function isStarterSourcePath(path: string): boolean {
  return (
    portableUnder("src", path) &&
    SOURCE_EXTENSIONS.some((extension) => path.endsWith(extension)) &&
    !path.endsWith(".d.ts") &&
    !path.endsWith(".module.css")
  );
}

/** A starter asset path: `public/` and POSIX segments. */
export function isStarterAssetPath(path: string): boolean {
  return portableUnder("public", path);
}

function portableUnder(folder: "src" | "public", path: string): boolean {
  const segments = path.split("/");
  return (
    segments.length >= 2 &&
    segments[0] === folder &&
    segments.every(
      (segment) => segment !== "" && segment !== "." && segment !== ".." && !segment.includes("\\"),
    )
  );
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const MANIFEST_KEYS = ["title", "description", "dependencies", "configuration"];

/**
 * Owns a starter manifest's value (`starter.json`, or the same keys of an opening): at most
 * `title` and `description` (non-empty text), `dependencies` (package name to an exact version or
 * an `https:` URL) and `configuration` (at most `execution`, an object). Throws a TypeError naming
 * the first check it fails.
 */
export function parseStarterManifest(
  value: unknown,
): Pick<Starter, "dependencies" | "configuration" | "title" | "description"> {
  if (!plainObject(value)) throw new TypeError("is not a JSON object");
  const extra = Object.keys(value).filter((key) => !MANIFEST_KEYS.includes(key));
  if (extra.length > 0)
    throw new TypeError(`has keys other than ${MANIFEST_KEYS.join(", ")}: ${extra.join(", ")}`);
  const { title, description, dependencies = {}, configuration = {} } = value;
  for (const [key, text] of [
    ["title", title],
    ["description", description],
  ] as const) {
    if (text !== undefined && (typeof text !== "string" || text.trim() === ""))
      throw new TypeError(`has a ${key} that is not non-empty text`);
  }
  if (!plainObject(dependencies)) throw new TypeError("has dependencies that are not an object");
  for (const [name, specifier] of Object.entries(dependencies)) {
    if (!PACKAGE_NAME.test(name))
      throw new TypeError(`declares ${JSON.stringify(name)}, no package name`);
    if (
      typeof specifier !== "string" ||
      !(EXACT_VERSION.test(specifier) || URL.parse(specifier)?.protocol === "https:")
    ) {
      throw new TypeError(`declares ${name} as neither an exact version nor an https: URL`);
    }
  }
  if (!plainObject(configuration)) throw new TypeError("has a configuration that is not an object");
  const settings = Object.keys(configuration).filter((key) => key !== "execution");
  if (settings.length > 0)
    throw new TypeError(`configures more than execution: ${settings.join(", ")}`);
  const { execution } = configuration;
  if (execution !== undefined && !plainObject(execution))
    throw new TypeError("configures an execution that is not an object");
  return Object.freeze({
    ...(title === undefined ? {} : { title: title as string }),
    ...(description === undefined ? {} : { description: description as string }),
    dependencies: Object.freeze(
      Object.fromEntries(
        Object.entries(dependencies as Record<string, string>).sort(([left], [right]) =>
          left < right ? -1 : 1,
        ),
      ),
    ),
    configuration: Object.freeze(execution === undefined ? {} : { execution }),
  });
}

/**
 * Callers pass files and assets in strict bytewise path order, as `readStarter` and an opening
 * hold them. The routing and configuration are content: the history a starter opens with is
 * compiled under them. A starter without a manifest or assets hashes its routing and files alone,
 * as before starters had either.
 */
export function starterContentHash(starter: StarterContent): StarterContentHash {
  const content: Record<string, unknown> = {
    routing: starter.routing,
    files: starter.files.map((file) => [file.path, file.content]),
  };
  if (Object.keys(starter.dependencies).length > 0) content.dependencies = starter.dependencies;
  if (starter.configuration.execution !== undefined) content.configuration = starter.configuration;
  if (starter.assets.length > 0)
    content.assets = starter.assets.map((asset) => [asset.path, sha256Hex(asset.bytes)]);
  return `sha256:${sha256Hex(JSON.stringify(content))}`;
}

/**
 * A starter history's lineage: one per image and starter content, so two starters on one image,
 * or one starter edited, never share a session.
 */
export function starterHistoryIdentity(
  imageVersion: string,
  contentHash: string,
): { sessionId: string; walEpoch: string } {
  if (!/^[0-9a-f]{64}$/u.test(imageVersion))
    throw new TypeError("starter image version must be exact");
  if (!/^sha256:[0-9a-f]{64}$/u.test(contentHash))
    throw new TypeError("starter content hash must be exact");
  const derived = (label: string) =>
    sha256Hex(`${label}:${imageVersion}:${contentHash}`).slice(0, 32);
  return {
    sessionId: `session:${derived("starter-session-v2")}`,
    walEpoch: `epoch:${derived("starter-wal-v2")}`,
  };
}

/**
 * The opening file `karst create` writes for a history-sourced project: the starter's name, its
 * content hash, routing, manifest and files, and its assets base64-encoded, so the first opening
 * needs no starter from the release. karstbox configures its project from it.
 */
export function starterOpeningText(starter: Starter): string {
  return `${JSON.stringify({
    schema: PROJECT_OPENING_SCHEMA,
    starter: starter.name,
    contentHash: starterContentHash(starter),
    routing: starter.routing,
    dependencies: starter.dependencies,
    configuration: starter.configuration,
    files: starter.files,
    assets: starter.assets.map((asset) => ({
      path: asset.path,
      bytes: Buffer.from(asset.bytes).toString("base64"),
    })),
  })}\n`;
}

/**
 * A project configuration's text with `routing` replaced by a starter's and the starter's
 * `execution` settings merged over its own: karstbox's configuration for that starter, from
 * the image's starter configuration, which has no routing.
 */
export function withStarterConfiguration(
  configurationText: string,
  starter: Pick<Starter, "routing" | "configuration">,
): string {
  const { routing: _replaced, ...configuration } = JSON.parse(configurationText) as Record<
    string,
    unknown
  >;
  const { execution } = starter.configuration;
  if (execution !== undefined) {
    const own = configuration.execution;
    configuration.execution = { ...(plainObject(own) ? own : {}), ...execution };
  }
  const configured =
    starter.routing === null ? configuration : { ...configuration, routing: starter.routing };
  return `${JSON.stringify(configured, null, 2)}\n`;
}

/** The `package.json` groups a starter's packages may not repeat a name from. */
const DEPENDENCY_GROUPS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;
type DependencyGroups = Readonly<
  Partial<Record<(typeof DEPENDENCY_GROUPS)[number], Readonly<Record<string, string>>>>
>;

/**
 * A project's `dependencies` with a starter's added. A starter may not redeclare a package the
 * project already declares in any dependency group (the release's packages, `karst`, the build
 * tools); `declared` may be a whole `package.json`, whose other keys are not read.
 */
export function withStarterDependencies(
  declared: DependencyGroups,
  starter: Pick<Starter, "name" | "dependencies">,
): Record<string, string> {
  const repeated = Object.keys(starter.dependencies).filter((name) =>
    DEPENDENCY_GROUPS.some((group) => {
      const declaredGroup = declared[group];
      return declaredGroup !== undefined && Object.hasOwn(declaredGroup, name);
    }),
  );
  if (repeated.length > 0)
    throw new TypeError(`starter ${starter.name} redeclares ${repeated.join(", ")}`);
  return { ...declared.dependencies, ...starter.dependencies };
}

/**
 * A `package.json` text with a starter's packages added to its `dependencies`
 * ({@link withStarterDependencies}): karstbox's manifest for that starter, from the image's
 * starter manifest.
 */
export function withStarterManifest(
  manifestText: string,
  starter: Pick<Starter, "name" | "dependencies">,
): string {
  const manifest = JSON.parse(manifestText) as DependencyGroups;
  return `${JSON.stringify({ ...manifest, dependencies: withStarterDependencies(manifest, starter) }, null, 2)}\n`;
}

/**
 * The starters this module ships: the checkout's `packages/catalog/starters/` from source, or the
 * running release's `starters/`, since release chunks sit in `dist/` beside it.
 */
export function startersDirectory(): string {
  return fileURLToPath(new URL("../starters/", import.meta.url));
}

/** The placeholder files of the starter `name` under `root` (`STARTER_PLACEHOLDERS`), path to text. */
export function starterPlaceholders(name: string, root: string): ReadonlyMap<string, string> {
  if ((STARTER_PLACEHOLDERS[name] ?? []).length === 0) return new Map();
  return starterPlaceholdersOf(name, readStarter(name, root).files);
}

/**
 * The placeholder files of the starter `name` (`STARTER_PLACEHOLDERS`) among `files`, that starter's
 * files as a project opened with them (a history-sourced project's opening), path to text. A
 * placeholder `files` lacks is not one.
 */
export function starterPlaceholdersOf(
  name: string,
  files: readonly StarterFile[],
): ReadonlyMap<string, string> {
  const placeholders = new Map<string, string>();
  for (const path of STARTER_PLACEHOLDERS[name] ?? []) {
    const file = files.find((entry) => entry.path === path);
    if (file !== undefined) placeholders.set(path, file.content);
  }
  return placeholders;
}

/**
 * Every starter name, sorted.
 * Refuses a directory whose name is not a starter name, so a misnamed starter cannot go unseen.
 */
export function starterNames(root: string): readonly string[] {
  const names = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const invalid = names.filter((name) => !STARTER_NAME.test(name));
  if (invalid.length > 0)
    throw new TypeError(`invalid starter directory name(s): ${invalid.join(", ")}`);
  return Object.freeze(names);
}

const bytewise = (left: { path: string }, right: { path: string }) =>
  Buffer.compare(Buffer.from(left.path), Buffer.from(right.path));

/**
 * Every regular file under `<root>/<name>/<folder>/` by its project path; refuses any other entry,
 * a symbolic link included, as `refused(path)` names it.
 */
function folderFiles(
  root: string,
  name: string,
  folder: "src" | "public",
  refused: (path: string) => string,
): { path: string; absolute: string }[] {
  const base = join(root, name, folder);
  const found: { path: string; absolute: string }[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = join(directory, entry.name);
      const path = posix.join(folder, relative(base, absolute).split(sep).join("/"));
      if (entry.isDirectory()) walk(absolute);
      else if (entry.isFile()) found.push({ path, absolute });
      else throw new TypeError(`starter ${name}: ${refused(path)}`);
    }
  };
  walk(base);
  return found;
}

function present(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * Reads one starter. Refuses an unknown name, a non-source file, a starter without `src/app.tsx`,
 * an invalid `starter.json`, and a `public/` entry that is not a regular file. A starter without
 * `starter.json` and `public/` has no title or description, declares no packages, sets no
 * configuration and has no assets.
 */
export function readStarter(name: string, root: string): Starter {
  if (!starterNames(root).includes(name))
    throw new TypeError(`unknown starter ${JSON.stringify(name)}`);
  const notSource = (path: string) =>
    `${path.slice("src/".length)} is not a source file (${SOURCE_EXTENSIONS.join(", ")})`;
  const files: StarterFile[] = folderFiles(root, name, "src", notSource).map(
    ({ path, absolute }) => {
      if (!isStarterSourcePath(path)) throw new TypeError(`starter ${name}: ${notSource(path)}`);
      return Object.freeze({ path, content: UTF8.decode(readFileSync(absolute)) });
    },
  );
  if (!files.some((file) => file.path === "src/app.tsx"))
    throw new TypeError(`starter ${name} has no src/app.tsx`);
  files.sort(bytewise);
  const manifestPath = join(root, name, STARTER_MANIFEST);
  let manifest: Pick<Starter, "dependencies" | "configuration" | "title" | "description"> =
    Object.freeze({
      dependencies: Object.freeze({}),
      configuration: Object.freeze({}),
    });
  if (present(manifestPath)) {
    try {
      manifest = parseStarterManifest(JSON.parse(UTF8.decode(readFileSync(manifestPath))));
    } catch (error) {
      throw new TypeError(`starter ${name}: ${STARTER_MANIFEST} ${(error as Error).message}`, {
        cause: error,
      });
    }
  }
  const assets: StarterAsset[] = present(join(root, name, "public"))
    ? folderFiles(root, name, "public", (path) => `${path} is not a regular file`).map(
        ({ path, absolute }) => {
          if (!isStarterAssetPath(path))
            throw new TypeError(`starter ${name}: ${path} is not a portable asset path`);
          return Object.freeze({ path, bytes: new Uint8Array(readFileSync(absolute)) });
        },
      )
    : [];
  assets.sort(bytewise);
  return Object.freeze({
    name,
    files: Object.freeze(files),
    routing: starterRouting(name),
    dependencies: manifest.dependencies,
    configuration: manifest.configuration,
    assets: Object.freeze(assets),
    ...(manifest.title === undefined ? {} : { title: manifest.title }),
    ...(manifest.description === undefined ? {} : { description: manifest.description }),
  });
}
