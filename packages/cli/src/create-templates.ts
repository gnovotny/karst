import { SOLID_ECOSYSTEM as SOLID, RELEASE_PATCHES } from "@karst/catalog/solid-ecosystem";
import { isSelectedSavedProjectAssetPathV2 } from "@karst/authoring/project-preparation-foundation";
import { npmClosurePinOverrides, type ReleaseClosurePin } from "@karst/dependencies/release";
import { RELEASE_DIRECT_PACKAGES } from "@karst/project-service/release-direct-packages";
import {
  DEFAULT_STARTER,
  readStarter,
  STARTER_RECORD_PATH,
  STARTER_RECORD_SCHEMA,
  starterNames,
  starterOpeningText,
  startersDirectory,
  withStarterDependencies,
  type Starter,
  type StarterAsset,
  type StarterConfiguration,
  type StarterRecord,
  type StarterRouting,
} from "@karst/catalog/starters";

/** A file carried by the release-owned starter template. */
export interface EmbeddedTemplateFile {
  readonly path: string;
  readonly content: string;
}

/**
 * A complete, deterministic starter: generated files plus the release starter's sources, and a
 * folder-sourced project's `public/` assets as bytes.
 */
export interface EmbeddedTemplate {
  readonly files: readonly EmbeddedTemplateFile[];
  readonly assets: readonly StarterAsset[];
}

function file(path: string, content: string): EmbeddedTemplateFile {
  return Object.freeze({ path, content });
}

/** The starter's TypeScript configuration; `karst eject --native` writes the same bytes. */
export const STARTER_TSCONFIG_JSON =
  '{\n  "compilerOptions": {\n    "jsx": "preserve",\n    "jsxImportSource": "@solidjs/web",\n    "target": "ESNext",\n    "allowSyntheticDefaultImports": true,\n    "esModuleInterop": true,\n    "isolatedModules": true,\n    "module": "ESNext",\n    "moduleResolution": "bundler",\n    "allowImportingTsExtensions": true,\n    "noEmit": true,\n    "strict": true,\n    "skipLibCheck": true,\n    "types": ["vite/client"]\n  }\n}\n';

/**
 * A file-pages starter's TypeScript configuration: it types the router's `virtual:file-routes`
 * import as the plugin does, as `karst eject --native` writes it.
 */
const FILE_PAGES_TSCONFIG_JSON = STARTER_TSCONFIG_JSON.replace(
  '"types": ["vite/client"]',
  '"types": ["vite/client", "filesystem-routing/types"]',
);

/**
 * The starter's Vite configuration for `dev:native`. A file-pages starter adds the pinned
 * `fileRoutes()` plugin over its default `src/routes`, with two of the options
 * `karst eject --native` sets: pages delivered eagerly (`codeSplitting: false`), and the Solid
 * plugin compiling the route modules' `?pick=` ids. It omits the export's one-instance page
 * router and server pick resolution (`oneInstancePerRouteFile`) and its HTTP method routes.
 */
function starterViteConfig(routing: StarterRouting | null): string {
  return (
    'import solid from "@solidjs/vite-plugin";\n' +
    'import tailwindcss from "@tailwindcss/vite";\n' +
    (routing === null ? "" : 'import { fileRoutes } from "filesystem-routing/vite";\n') +
    'import { defineConfig } from "vite";\n\n' +
    "export default defineConfig({\n" +
    (routing === null
      ? "  plugins: [solid({ start: true, diagnostics: true }), tailwindcss()],\n"
      : '  plugins: [solid({ start: true, diagnostics: true, extensions: [".tsx"] }), ' +
        "fileRoutes({ codeSplitting: false }), tailwindcss()],\n") +
    "  server: { port: 3000 },\n" +
    "  build: {\n" +
    '    target: "esnext",\n' +
    "    assetsInlineLimit: 0,\n" +
    "  },\n" +
    "});\n"
  );
}

/** Node and package-manager ranges the starter declares. */
function starterEngines(packageManager: "npm" | "pnpm"): Record<string, string> {
  return { node: ">=24.15.0 <25 || 26.x", [packageManager]: "11.x || 12.x" };
}

/** The starter's runtime dependencies; `karst` is the caller's release dependency. */
export function starterDependencies(karstDependency: string): Record<string, string> {
  return { ...RELEASE_DIRECT_PACKAGES, karst: karstDependency };
}

/**
 * The TypeScript an exported project carries as its own toolchain. Karst checks with no
 * project TypeScript, so a created project declares none; native eject (and the karstbox export,
 * which runs it) adds this exact version to the `package.json` it writes.
 */
export const EXPORTED_TYPESCRIPT_VERSION = "7.1.0-dev.20261011.1";

/**
 * npm `overrides` an export adds with that TypeScript. It is a prerelease, which `valibot`'s
 * optional peer `typescript: >=5` (in the release closure) does not admit; without `valibot`'s rule
 * npm refuses every later install with ERESOLVE. The rule is scoped to `valibot`, so a project
 * package that needs another TypeScript keeps its own range.
 */
export const EXPORTED_TYPESCRIPT_NPM_OVERRIDES: Readonly<Record<string, unknown>> = Object.freeze({
  valibot: Object.freeze({ typescript: "$typescript" }),
});

/**
 * A ranged edge inside the release's library partition closure, held at the version the
 * release compiled (`release-metadata.json` `libraryPartition.pins`). The pnpm override is scoped
 * to the exact parent; npm has no rule for one edge, so its rule is top-level
 * (`npmClosurePinOverrides`). The service serves the shipped partition only to a project that
 * installs exactly these files.
 */
export type { ReleaseClosurePin };

/**
 * npm `overrides` holding the starter's fixed edges and the release's closure pins. `solid-js`
 * depends on `@solidjs/signals` by range, so the rule holds it at the catalog pin the project
 * declares. `ws` is held at
 * the version PGlite's recorded optional edge names (`NPM_PATCH_APPLIER_SOURCE`): PGlite resolves
 * the hoisted `ws` that Pi's ranged edge installs, and a newer registry release would otherwise
 * fail that check on a fresh install.
 */
function npmOverrides(pins: readonly ReleaseClosurePin[]): Record<string, unknown> {
  return replaceNpmClosurePins(
    {
      "@solidjs/signals": SOLID["@solidjs/signals"],
      ws: "8.22.0",
    },
    [],
    pins,
  );
}

/** pnpm `overrides` lines holding the starter's fixed edges and the release's closure pins. */
function pnpmOverrideLines(pins: readonly ReleaseClosurePin[]): string[] {
  const entries = new Map<string, string>([
    ["solid-js>@solidjs/signals", SOLID["@solidjs/signals"]],
  ]);
  for (const pin of pins) {
    const key = `${pin.parent}@${pin.parentVersion}>${pin.dependency}`;
    const prior = entries.get(key);
    if (prior !== undefined && prior !== pin.version)
      throw new Error(`closure pin conflicts at ${key}`);
    entries.set(key, pin.version);
  }
  return [...entries].map(([key, version]) => `  '${key}': ${version}`);
}

/**
 * Upgrade: replace one release's closure pins with the next release's in a project's override
 * configuration (`pnpm-workspace.yaml` text or npm `overrides`), leaving every other override as
 * the project has it. A project override on a new pin's edge with another version is a conflict.
 */
export function replacePnpmClosurePins(
  workspace: string,
  before: readonly ReleaseClosurePin[],
  after: readonly ReleaseClosurePin[],
): string {
  const lineOf = (pin: ReleaseClosurePin) =>
    `  '${pin.parent}@${pin.parentVersion}>${pin.dependency}': ${pin.version}`;
  const removed = new Set(before.map(lineOf));
  const lines = workspace.split("\n").filter((line) => !removed.has(line));
  const added: string[] = [];
  for (const pin of after) {
    const key = `  '${pin.parent}@${pin.parentVersion}>${pin.dependency}':`;
    const prior = lines.find((line) => line.startsWith(key));
    if (prior === undefined) added.push(lineOf(pin));
    else if (prior !== lineOf(pin))
      throw new Error(`closure pin conflicts with the project override ${prior.trim()}`);
  }
  const at = lines.indexOf("overrides:");
  if (at >= 0) lines.splice(at + 1, 0, ...added);
  else if (added.length > 0)
    lines.splice(lines.at(-1) === "" ? -1 : lines.length, 0, "overrides:", ...added);
  return lines.join("\n");
}

/**
 * npm: the pin rules come first in the result, because npm takes the first rule a key matches
 * and the Karst installer applies the pins ahead of the project's rules. Pins that hold one
 * dependency at two versions throw KST_RELEASE_PIN_CONFLICT.
 */
export function replaceNpmClosurePins(
  overrides: Readonly<Record<string, unknown>>,
  before: readonly ReleaseClosurePin[],
  after: readonly ReleaseClosurePin[],
): Record<string, unknown> {
  const removed = npmClosurePinOverrides(before);
  const pins = npmClosurePinOverrides(after);
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(overrides)) {
    if (removed[key] === value || pins[key] === value) continue;
    if (Object.hasOwn(pins, key)) throw new Error(`closure pin conflicts with the override ${key}`);
    rest[key] = value;
  }
  return { ...pins, ...rest };
}

/** The starter's build and editor dependencies. */
export function starterDevDependencies(): Record<string, string> {
  return {
    "@solidjs/babel-plugin": SOLID["@solidjs/babel-plugin"],
    "@solidjs/compiler": SOLID["@solidjs/compiler"],
    "@solidjs/vite-plugin": SOLID["@solidjs/vite-plugin"],
    "@tailwindcss/vite": "4.3.2",
    "@types/node": "24.13.2",
    tailwindcss: "4.3.2",
    vite: "8.1.7",
  };
}

function configurationFile(
  routing: StarterRouting | null,
  nativeFilesystem: boolean,
  configuration: StarterConfiguration,
): EmbeddedTemplateFile {
  const executionEntry =
    configuration.execution === undefined
      ? ""
      : `,\n  "execution": ${JSON.stringify(configuration.execution, null, 2).replaceAll("\n", "\n  ")}`;
  const routingEntry =
    routing === null
      ? ""
      : `,\n  "routing": {\n    "directory": ${JSON.stringify(routing.directory)},\n    "pages": ${JSON.stringify(routing.pages)}\n  }`;
  return file(
    "karst.config.json",
    `{\n  "data": {\n    "database": {\n      "kind": "sqlite"\n    }\n  },\n  "agent": {\n    "protocols": ["bash", "patch", "source-edit"]\n  },\n  "authoring": {\n    "nativeFilesystem": ${nativeFilesystem}\n  }${executionEntry}${routingEntry}\n}\n`,
  );
}

/**
 * The generated project files for a starter's routing and configuration; the browser image's tree
 * configures neither.
 */
function commonFiles(
  routing: StarterRouting | null,
  nativeFilesystem: boolean,
  configuration: StarterConfiguration = {},
): readonly EmbeddedTemplateFile[] {
  return [
    file(".env.example", "# This project's database requires no environment variables.\n"),
    file(".gitignore", "node_modules\ndist\n.karst/\n.karst-release/\nkarst-env.d.ts\n.env\n"),
    ...(nativeFilesystem
      ? [
          file(
            "TYPES.md",
            "# Project types\n\nRun `pnpm types` (or `npm run types`) after editing collection declarations. This regenerates `karst-env.d.ts` from local source using installed dependencies, with Karst stopped. No watch service or database is required. Your IDE discovers the generated collection registry and `karst/db/schema` exports through normal TypeScript resolution. Do not edit or commit the generated file. Build regenerates it first and stops if generation fails.\n",
          ),
        ]
      : []),
    ...(nativeFilesystem ? [file("public/.gitkeep", "")] : []),
    configurationFile(routing, nativeFilesystem, configuration),
    file(
      "tsconfig.json",
      routing !== null && nativeFilesystem ? FILE_PAGES_TSCONFIG_JSON : STARTER_TSCONFIG_JSON,
    ),
    ...(nativeFilesystem ? [file("vite.config.ts", starterViteConfig(routing))] : []),
  ];
}

/** Scripts whose commands read the project folder. */
const FOLDER_ONLY_SCRIPTS: readonly string[] = ["dev:native", "types", "build"];

/**
 * The pinned `filesystem-routing` (ENVIRONMENT D38): the file-pages Vite plugin a folder-sourced
 * project's `dev:native` runs, and the exported Vite build and HTTP middleware.
 */
export const FILESYSTEM_ROUTING_VERSION = "0.5.0";

/**
 * Dev dependencies only those scripts use. A history-sourced project, the karstbox image's
 * included, has no such script.
 */
const FOLDER_ONLY_DEV_DEPENDENCIES: Readonly<Record<string, string>> = Object.freeze({
  "filesystem-routing": FILESYSTEM_ROUTING_VERSION,
});

// The published GenAI SDK already contains its runtime; its install/prepare hooks are unnecessary.
// Preserve the workspace's explicit denial when the Pi dependency closure enters a project.
// `workerd` (an export's on-demand Cloudflare plugin) runs without its postinstall; denying it here
// lets `npm install` and `pnpm add` of the plugin succeed under the project's script policy.
const DENIED_LIFECYCLE_PACKAGES = ["@google/genai", "workerd"] as const;

/**
 * The starters `karst create --example <name>` selects from `starters` (default the release's);
 * without the flag it is {@link DEFAULT_STARTER}.
 */
export function exampleStarters(starters: string = startersDirectory()): readonly string[] {
  return starterNames(starters);
}

/**
 * Build a project manifest from release/runtime inputs. Keeping this function
 * here makes the generated bytes independent of filesystem templates while
 * leaving version and install policy to the running release. The starter's own packages
 * (`starter.json`) join the release's in `dependencies`; the install writes their lock entries.
 */
export function projectManifest(
  projectName: string,
  karstDependency: string,
  packageManager: "npm" | "pnpm",
  packageManagerVersion: string,
  allowScripts: readonly string[],
  nativeFilesystem = true,
  closurePins: readonly ReleaseClosurePin[] = [],
  starter: Pick<Starter, "name" | "dependencies"> | null = null,
): string {
  const dependencies = starterDependencies(karstDependency);
  const devDependencies = {
    ...starterDevDependencies(),
    ...(nativeFilesystem ? FOLDER_ONLY_DEV_DEPENDENCIES : {}),
  };
  const manifest: Record<string, unknown> = {
    name: projectName,
    version: "0.0.0",
    private: true,
    type: "module",
    engines: starterEngines(packageManager),
    karst: {
      createdWith: {
        packageManager: `${packageManager}@${packageManagerVersion}`,
      },
    },
    scripts: {
      start: "karst start",
      "dev:native": "vite",
      agent: "karst agent",
      "karst:inspect": "karst inspect",
      types: "karst types",
      build: "karst types && vite build",
    },
    // A starter redeclares nothing create writes in either source mode.
    dependencies:
      starter === null
        ? dependencies
        : withStarterDependencies(
            {
              dependencies,
              devDependencies: { ...devDependencies, ...FOLDER_ONLY_DEV_DEPENDENCIES },
            },
            starter,
          ),
    devDependencies,
  };
  if (!nativeFilesystem) {
    const scripts = manifest.scripts as Record<string, string>;
    for (const name of FOLDER_ONLY_SCRIPTS) delete scripts[name];
  }
  if (packageManager === "npm") {
    manifest.allowScripts = Object.fromEntries([
      ...allowScripts.map((name) => [name, true] as const),
      ...DENIED_LIFECYCLE_PACKAGES.map((name) => [name, false] as const),
    ]);
    manifest.overrides = npmOverrides(closurePins);
    (manifest.scripts as Record<string, string>).postinstall = `node ${NPM_PATCH_APPLIER}`;
  }
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

const NPM_PATCH_APPLIER = "patches/apply.mjs";

// npm's postinstall applies the release patches (docs/guides/solid-upgrade.md, ENVIRONMENT.md
// D48) and records PGlite's missing optional ws edge, matching pnpm's packageExtensions below.
const NPM_PATCH_APPLIER_SOURCE = `// Generated by \`karst create\` and \`karst upgrade\`. npm has no \`patchedDependencies\` or
// \`packageExtensions\`, so \`postinstall\` applies the release patches and records PGlite's ws edge.
// Every installed copy of a patched version is patched, nested ones included, as pnpm does; a copy
// of another version is left alone. Patch source bytes that match neither side stop the install.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";

const PATCHES = __PATCHES__;

function parse(diff) {
  const files = [];
  const lines = diff.split("\\n");
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith("+++ b/")) {
      files.push({ path: lines[i].slice(6), hunks: [] });
      continue;
    }
    const header = /^@@ -(\\d+)(?:,(\\d+))? \\+(\\d+)(?:,(\\d+))? @@/.exec(lines[i]);
    if (header === null) continue;
    const hunk = { oldStart: Number(header[1]), newStart: Number(header[3]), oldLines: [], newLines: [] };
    let oldCount = Number(header[2] ?? 1);
    let newCount = Number(header[4] ?? 1);
    while (oldCount > 0 || newCount > 0) {
      const line = lines[++i];
      if (line === undefined) throw new Error("truncated patch");
      const body = line.slice(1);
      if (line.startsWith("-")) { hunk.oldLines.push(body); oldCount--; }
      else if (line.startsWith("+")) { hunk.newLines.push(body); newCount--; }
      else { hunk.oldLines.push(body); hunk.newLines.push(body); oldCount--; newCount--; }
    }
    files.at(-1).hunks.push(hunk);
  }
  return files;
}

// Applies hunks at their exact positions; undefined when any hunk's source side does not match.
function apply(text, hunks, reverse) {
  const lines = text.split("\\n");
  let offset = 0;
  for (const hunk of hunks) {
    const from = reverse ? hunk.newLines : hunk.oldLines;
    const to = reverse ? hunk.oldLines : hunk.newLines;
    const at = (reverse ? hunk.newStart : hunk.oldStart) - 1 + offset;
    if (from.some((line, index) => lines[at + index] !== line)) return undefined;
    lines.splice(at, from.length, ...to);
    offset += to.length - from.length;
  }
  return lines.join("\\n");
}

const lockPath = "package-lock.json";
const lock = JSON.parse(readFileSync(lockPath, "utf8"));
if (lock.lockfileVersion !== 3 || !lock.packages) throw new Error("expected npm package-lock v3");

for (const { name, version, path } of PATCHES) {
  const suffix = \`node_modules/\${name}\`;
  for (const location of Object.keys(lock.packages)) {
    if (location !== suffix && !location.endsWith(\`/\${suffix}\`)) continue;
    let installed;
    try {
      installed = JSON.parse(readFileSync(join(location, "package.json"), "utf8")).version;
    } catch {
      continue;
    }
    if (installed !== version) continue;
    for (const file of parse(readFileSync(path, "utf8"))) {
      const target = join(location, file.path);
      const text = readFileSync(target, "utf8");
      const patched = apply(text, file.hunks, false);
      if (patched !== undefined) {
        writeFileSync(target, patched);
        continue;
      }
      if (apply(text, file.hunks, true) === undefined) {
        throw new Error(\`\${location}@\${version}: \${file.path} matches neither side of \${path}\`);
      }
    }
    console.log(\`applied \${path} to \${location}\`);
  }
}

// PGlite dynamically imports ws without declaring it. Record only the pinned edge against
// npm's existing locked and installed resolution; never create or substitute a package row.
let changed = false;
for (const [location, row] of Object.entries(lock.packages)) {
  if (!location.endsWith("/node_modules/@electric-sql/pglite") && location !== "node_modules/@electric-sql/pglite") continue;
  if (row.version !== "0.5.13") continue;
  const issuer = join(process.cwd(), location, "package.json");
  const wsPath = createRequire(issuer).resolve("ws/package.json");
  const wsLocation = relative(process.cwd(), wsPath).replace(/\\\\/g, "/").replace(/\\/package\\.json$/, "");
  const installed = JSON.parse(readFileSync(wsPath, "utf8"));
  if (installed.name !== "ws" || installed.version !== "8.22.0" || lock.packages[wsLocation]?.version !== "8.22.0") {
    throw new Error("PGlite 0.5.13 requires locked and installed ws 8.22.0");
  }
  const declared = row.optionalDependencies?.ws;
  if (declared !== undefined && declared !== "8.22.0") throw new Error("PGlite 0.5.13 requires optional ws 8.22.0");
  if (declared === undefined) {
    row.optionalDependencies = { ...row.optionalDependencies, ws: "8.22.0" };
    changed = true;
  }
}
if (changed) writeFileSync(lockPath, JSON.stringify(lock, null, 2) + "\\n");
`;

export type ReleasePatch = (typeof RELEASE_PATCHES)[number];

/**
 * The files that carry `patches` into a project: each patch file and, for npm, the
 * `postinstall` applier naming them.
 */
export function releasePatchFiles(
  packageManager: "npm" | "pnpm",
  patches: readonly ReleasePatch[],
): readonly EmbeddedTemplateFile[] {
  const files = patches.map((patch) => file(patch.path, patch.content));
  if (packageManager === "pnpm") return files;
  const roster = patches.map(({ name, version, path }) => ({ name, version, path }));
  return [
    ...files,
    file(
      NPM_PATCH_APPLIER,
      NPM_PATCH_APPLIER_SOURCE.replace("__PATCHES__", JSON.stringify(roster, null, 2)),
    ),
  ];
}

/** The pnpm `patchedDependencies` block for `patches`; none for no patches. */
function pnpmPatchLines(patches: readonly ReleasePatch[]): readonly string[] {
  if (patches.length === 0) return [];
  // A scoped key (`@solidjs/web@…`) starts with a YAML indicator and must be quoted.
  return [
    "patchedDependencies:",
    ...patches.map((patch) => {
      const key = `${patch.name}@${patch.version}`;
      return `  ${key.startsWith("@") ? `'${key}'` : key}: ${patch.path}`;
    }),
  ];
}

/**
 * `pnpm-workspace.yaml` with its `patchedDependencies` block replaced by `patches`'s, and the
 * patch paths the replaced block named. Every entry of the block is the installed release's: the
 * release check refuses a lockfile recording any other patch (KST_PROJECT_PATCH_UNSUPPORTED).
 */
export function replacePnpmReleasePatches(
  workspace: string,
  patches: readonly ReleasePatch[],
): { readonly text: string; readonly previous: readonly string[] } {
  const lines = workspace.split("\n");
  const block = pnpmPatchLines(patches);
  const start = lines.indexOf("patchedDependencies:");
  if (start < 0) {
    if (block.length > 0) lines.splice(lines.at(-1) === "" ? -1 : lines.length, 0, ...block);
    return { text: lines.join("\n"), previous: [] };
  }
  let end = start + 1;
  const previous: string[] = [];
  for (; end < lines.length && lines[end]!.startsWith(" "); end++) {
    const entry = /^ +(['"]?).+\1: *(['"]?)(.+?)\2 *$/u.exec(lines[end]!);
    if (entry === null)
      throw new Error(`pnpm-workspace.yaml: unreadable patch entry ${lines[end]}`);
    previous.push(entry[3]!);
  }
  lines.splice(start, end - start, ...block);
  return { text: lines.join("\n"), previous };
}

/**
 * The patch paths an npm project's `patches/apply.mjs` applies: the installed release's roster,
 * as {@link releasePatchFiles} wrote it.
 */
export function npmApplierPatchPaths(applier: string): readonly string[] {
  const roster = /^const PATCHES = (\[\]|\[\n[\s\S]*?\n\]);$/mu.exec(applier);
  if (roster === null) throw new Error(`${NPM_PATCH_APPLIER} holds no release patch roster`);
  return (JSON.parse(roster[1]!) as readonly { readonly path: string }[]).map((row) => row.path);
}

export function packageManagerPolicy(
  packageManager: "npm" | "pnpm",
  registryUrl: string | undefined,
  allowScripts: readonly string[],
  closurePins: readonly ReleaseClosurePin[] = [],
  /** The release patches the project carries; a native export on the runtime archive passes fewer. */
  patches: readonly ReleasePatch[] = RELEASE_PATCHES,
): readonly EmbeddedTemplateFile[] {
  const registry = registryUrl === undefined ? "" : `registry=${registryUrl}\n`;
  const npmrc = packageManager === "npm" ? `${registry}strict-allow-scripts=true\n` : registry;
  const files = [file(".npmrc", npmrc), ...releasePatchFiles(packageManager, patches)];
  if (packageManager === "pnpm") {
    const lines = [
      "packages:",
      "  - .",
      "overrides:",
      ...pnpmOverrideLines(closurePins),
      // PGlite dynamically loads ws without declaring it; Pi makes that package reachable.
      // Record the exact optional edge so installed authority matches Node resolution.
      "packageExtensions:",
      "  '@electric-sql/pglite@0.5.13':",
      "    optionalDependencies:",
      "      ws: 8.22.0",
      "allowBuilds:",
    ];
    for (const name of allowScripts) {
      if (!DENIED_LIFECYCLE_PACKAGES.some((denied) => denied === name))
        lines.push(`  ${name}: true`);
    }
    for (const name of DENIED_LIFECYCLE_PACKAGES) lines.push(`  '${name}': false`);
    lines.push(...pnpmPatchLines(patches));
    files.push(file("pnpm-workspace.yaml", `${lines.join("\n")}\n`));
  }
  return files;
}

function starterRecordText(record: StarterRecord): string {
  return `${JSON.stringify(record, null, 2)}\n`;
}

/**
 * Every text file of a starter except the package manifest and package-manager policy: the
 * generated project files with the starter's configuration, the starter's sources (or,
 * history-sourced, its opening, which also carries its assets) and the starter record. With
 * {@link starterAssetFiles}, `karst create` writes these, and Reset writes them again; the
 * starter's packages are in `package.json`, which Reset keeps.
 */
export function starterFiles(
  selected: Starter,
  nativeFilesystem: boolean,
): readonly EmbeddedTemplateFile[] {
  // Every asset is one a folder capture takes, so both source modes open the same project.
  const outside = selected.assets.find((asset) => !isSelectedSavedProjectAssetPathV2(asset.path));
  if (outside !== undefined)
    throw new TypeError(`starter ${selected.name}: ${outside.path} is not a project asset`);
  // A history-sourced project keeps its sources only in `.karst/`: the opening file carries the
  // starter's files and assets, and the first opening builds from them.
  return [
    ...commonFiles(selected.routing, nativeFilesystem, selected.configuration),
    ...(nativeFilesystem
      ? selected.files.map((entry) => file(entry.path, entry.content))
      : [file(".karst/opening.json", starterOpeningText(selected))]),
    file(
      STARTER_RECORD_PATH,
      starterRecordText({
        schema: STARTER_RECORD_SCHEMA,
        starter: selected.name,
        nativeFilesystem,
      }),
    ),
  ];
}

/** The `public/` files a folder-sourced project of the starter holds; history-sourced, none. */
export function starterAssetFiles(
  selected: Starter,
  nativeFilesystem: boolean,
): readonly StarterAsset[] {
  return nativeFilesystem ? selected.assets : [];
}

/**
 * Every file a template writes, as its exact bytes: the text files as UTF-8, then the assets.
 * `karst create` writes these, and so does `pnpm spawn --source` (`writeSourceProject`).
 */
export function templateEntries(
  template: EmbeddedTemplate,
): readonly { readonly path: string; readonly bytes: Buffer }[] {
  return [
    ...template.files.map((file) => ({
      path: file.path,
      bytes: Buffer.from(file.content, "utf8"),
    })),
    ...template.assets.map((asset) => ({ path: asset.path, bytes: Buffer.from(asset.bytes) })),
  ];
}

/**
 * A created project's files. `starters` is the directory `starter` is read from (default the
 * release's `starters/`).
 */
export function embeddedTemplate(
  projectName: string,
  karstDependency: string,
  packageManager: "npm" | "pnpm",
  packageManagerVersion: string,
  registryUrl: string | undefined,
  allowScripts: readonly string[],
  nativeFilesystem = true,
  starter: string | null = DEFAULT_STARTER,
  closurePins: readonly ReleaseClosurePin[] = [],
  starters: string = startersDirectory(),
): EmbeddedTemplate {
  // No starter (`null`) is the browser image's project tree, which opens a starter bundle;
  // it has no starter record, so it has no Reset.
  const selected = starter === null ? null : readStarter(starter, starters);
  const files = [
    ...(selected === null
      ? commonFiles(null, nativeFilesystem)
      : starterFiles(selected, nativeFilesystem)),
    file(
      "package.json",
      projectManifest(
        projectName,
        karstDependency,
        packageManager,
        packageManagerVersion,
        allowScripts,
        nativeFilesystem,
        closurePins,
        selected,
      ),
    ),
    ...packageManagerPolicy(packageManager, registryUrl, allowScripts, closurePins),
  ];
  return Object.freeze({
    files: Object.freeze(files),
    assets: selected === null ? [] : starterAssetFiles(selected, nativeFilesystem),
  });
}
