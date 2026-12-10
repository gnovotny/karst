/**
 * Live Helm and catalog edits: sort a changed
 * checkout file into `swap`, `restart` or `ignore` by the input sets of what runs from it.
 *
 * Paths are checkout-relative and use `/`. The input sets:
 * - `loaded`: the files the service process loaded (the `start` child's load hook);
 * - `units`: each build cache unit's inputs (`release-build-cache.mjs` records), by unit name;
 * - `shell`: the browser-shell bundles' inputs;
 * - `tooling`: the runtime build scripts' own modules;
 * - `generators.catalog` / `generators.ui`: the generator scripts' import closures;
 * - `ssr`: whether the project serves with `delivery.ssr`.
 */

import { relative } from "node:path";
import { fileURLToPath } from "node:url";

import { UI_STYLESHEET as UI_STYLESHEET_FILE } from "../../packages/browser-shell/build.mjs";

/** The per-session style values, by the name the service takes them under. */
export const SESSION_VALUE_MODULES = Object.freeze({
  styleContract: "packages/style-engine/src/catalog-style-contract.gen.ts",
  componentClasses: "packages/catalog/src/component-classes.gen.ts",
});
/**
 * The service takes these values per session, so a swap may change them. The agent MCP proxy and
 * the Pi extension bundles (`executables`) embed the style contract only through shared imports
 * (`project-service/src/index.ts`, `authoring/project-session.ts`); neither compiles styles, so
 * those copies never decide what is served.
 */
export const SESSION_VALUE_FILES = Object.freeze(new Set(Object.values(SESSION_VALUE_MODULES)));

/** Build cache units a swap rebuilds, with the export they build. */
const SWAP_UNITS = Object.freeze(
  new Map([
    ["export-karst-helm", "helm"],
    ["export-karst-helm-panel", "helm"],
    ["export-karst-catalog", "catalog"],
    ["export-karst-catalog-graph", "catalog"],
  ]),
);
/** `dist/{catalog,helm}/server.js`: a restart input only with `delivery.ssr` on. */
const SSR_UNITS = Object.freeze(
  new Set(["export-karst-helm-server", "export-karst-catalog-server"]),
);
/** The declaration emit: a swap reruns it and restarts only when a declaration changed. */
const DECLARATION_UNIT = "declarations";

/**
 * Source trees the generators scan with their own reads, not imports (`catalog-program.mts`,
 * `panelSources`); they read TypeScript sources there, and the catalog theme.
 */
const CATALOG_GENERATOR_TREE = "packages/catalog/";
const PANEL_GENERATOR_TREES = Object.freeze([
  "packages/helm/src/panel/",
  "packages/chat/src/",
  "packages/browser-runtime/web/page-view/",
]);
const CATALOG_THEME = "packages/catalog/src/theme.css";
/** The catalog themes (`gen-catalog-themes.mts`), which the swap copies beside the catalog theme. */
const CATALOG_THEMES = "packages/catalog/src/themes/";
/** Helm Logs' ANSI tokens, which only the UI stylesheet reads. */
const LOGS_THEME = "packages/helm/src/panel/logs-theme.css";
const SCANNED_SOURCE = /\.tsx?$/u;
/** The UI stylesheet: the swap serves it, so the shell assets that also read it do not restart. */
export const UI_STYLESHEET = relative(
  fileURLToPath(new URL("../..", import.meta.url)),
  UI_STYLESHEET_FILE,
)
  .split("\\")
  .join("/");
/** A generator's temporary output (`.<name>.tmp-<pid>`), renamed over its target. */
const GENERATOR_TEMPORARY = /(?:^|\/)\.[^/]+\.tmp-\d+$/u;
/** The watcher's own modules: the supervisor process does not reload them. */
export const SUPERVISOR_MODULES = Object.freeze(
  new Set([
    "tools/karst-source.mjs",
    "tools/source-watch/supervisor.mjs",
    "tools/source-watch/classify.mjs",
    "tools/source-watch/child.mjs",
    "tools/source-watch/units.mjs",
    "packages/browser-shell/build.mjs",
  ]),
);

/** Generator outputs besides the `*.gen.*` files: the catalog chain rewrites these on every run. */
export const GENERATED_FILES = Object.freeze(
  new Set([
    "packages/karst/release-input-census.json",
    "packages/catalog/src/index.ts",
    "packages/catalog/src/solid/index.ts",
    "packages/karst/src/exports/catalog.ts",
  ]),
);
/** Trees only generators write: the derived element templates (`gen-derived-element-templates.mts`). */
export const GENERATED_TREES = Object.freeze(["packages/catalog/src/templates/elements/"]);

/** Whether a generator writes `path`; a path it creates or deletes is one too. */
export function generatedOutput(path) {
  return (
    GENERATED_FILES.has(path) ||
    GENERATED_TREES.some((tree) => path.startsWith(tree)) ||
    /\.gen\./u.test(path.slice(path.lastIndexOf("/") + 1))
  );
}

const IGNORED_SEGMENTS = new Set([
  "node_modules",
  "dist",
  ".git",
  ".karst",
  "test",
  "tests",
  "__tests__",
  ".vitest-reports",
]);
const RESTART_PREFIXES = ["scripts/", "packages/karst/scripts/", "patches/"];
const WORKSPACE_FILES = new Set(["pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc"]);

/** Readable names for the consumer kinds in a restart's cause (KST_RESTART_STARTED). */
export const CONSUMER_LABELS = Object.freeze({
  service: "loaded by the service",
  "child-process": "a child-process bundle",
  runtime: "a runtime unit",
  export: "a release export",
  "browser-shell": "a browser-shell bundle",
  declarations: "the declaration emit",
  ssr: "the SSR export",
  "build-tooling": "the runtime build",
  workspace: "workspace configuration",
  helm: "the Helm export",
  catalog: "the catalog export",
  generator: "a generator input",
  "session-value": "a session value",
  "not-running": "start is not running",
  unknown: "the input sets are unknown",
});

/**
 * The agent prompt Markdown and each variant's `prompts/variants/<id>/prompt.md`
 * (`scripts/gen-prompt-fragments.mjs` compiles them into `prompt-fragments.gen.ts`, which the
 * service loads); not the renders under `prompts/rendered/`.
 */
const PROMPT_SOURCE =
  /^packages\/authoring-surface\/prompts\/(?:[^/]+|variants\/[^/]+\/prompt)\.md$/u;

/** Whether `path` is agent prompt Markdown, which the supervisor regenerates (`generatePrompts`). */
export function promptSourcePath(path) {
  return PROMPT_SOURCE.test(path);
}

/** Whether no running process and no generator reads `path`. */
export function ignoredPath(path) {
  if (path.startsWith("docs/") || path.endsWith(".tsbuildinfo") || GENERATOR_TEMPORARY.test(path))
    return true;
  const parts = path.split("/");
  if (parts.some((part) => IGNORED_SEGMENTS.has(part))) return true;
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(parts.at(-1));
}

/** Workspace configuration: the lockfile, a `package.json`, a `tsconfig*`, `.npmrc`. */
export function workspacePath(path) {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name === "package.json" || name.startsWith("tsconfig") || WORKSPACE_FILES.has(path);
}

function unitConsumer(unit) {
  if (unit.startsWith("executables")) return "child-process";
  if (unit.startsWith("export-")) return "export";
  return "runtime";
}

/**
 * Classify one changed file: `{ outcome, consumer, unit? }`. A file a swap rebuilds is `swap` only
 * when nothing else running uses it, except that the service takes the per-session style values per
 * session. A file in no input set is `ignore`.
 */
export function classifyChange(path, sets) {
  if (ignoredPath(path)) return { outcome: "ignore", consumer: null };
  if (RESTART_PREFIXES.some((prefix) => path.startsWith(prefix)))
    return { outcome: "restart", consumer: "build-tooling" };
  if (workspacePath(path)) return { outcome: "restart", consumer: "workspace" };
  if (path.startsWith("packages/solid-kernel/"))
    return { outcome: "restart", consumer: "runtime", unit: "solid-kernel" };
  const sessionValue = SESSION_VALUE_FILES.has(path);
  if (!sessionValue && sets.loaded.has(path)) return { outcome: "restart", consumer: "service" };
  let swap;
  for (const [unit, inputs] of sets.units) {
    if (!inputs.has(path) || (sessionValue && unit.startsWith("executables"))) continue;
    const swapped = SWAP_UNITS.get(unit);
    if (swapped !== undefined) swap ??= { outcome: "swap", consumer: swapped, unit };
    else if (SSR_UNITS.has(unit)) {
      if (sets.ssr) return { outcome: "restart", consumer: "ssr", unit };
    } else if (unit !== DECLARATION_UNIT)
      return { outcome: "restart", consumer: unitConsumer(unit), unit };
  }
  if (sets.shell.has(path)) return { outcome: "restart", consumer: "browser-shell" };
  if (sets.tooling.has(path)) return { outcome: "restart", consumer: "build-tooling" };
  if (sessionValue) return { outcome: "swap", consumer: "session-value" };
  if (swap !== undefined) return swap;
  if (path === UI_STYLESHEET || generatorInput(path, sets) !== undefined)
    return { outcome: "swap", consumer: "generator" };
  if (sets.units.get(DECLARATION_UNIT)?.has(path))
    return { outcome: "restart", consumer: "declarations", unit: DECLARATION_UNIT };
  return { outcome: "ignore", consumer: null };
}

/** Which generator chain reads `path`: `catalog` (which includes the UI stylesheet), `ui`, or undefined. */
function generatorInput(path, sets) {
  const scanned = SCANNED_SOURCE.test(path) && !path.endsWith(".d.ts");
  if (
    (scanned && path.startsWith(CATALOG_GENERATOR_TREE)) ||
    path === CATALOG_THEME ||
    path.startsWith(CATALOG_THEMES) ||
    sets.generators.catalog.has(path)
  )
    return "catalog";
  if (
    (scanned && PANEL_GENERATOR_TREES.some((tree) => path.startsWith(tree))) ||
    path === LOGS_THEME ||
    sets.generators.ui.has(path)
  )
    return "ui";
  return undefined;
}

/**
 * The generators a set of changed files needs before the next build reads the checkout:
 * `catalog` (the whole catalog chain, which writes the UI stylesheet too), `ui`, or none.
 */
export function generatorsFor(paths, sets) {
  let ui = false;
  for (const path of paths) {
    if (ignoredPath(path)) continue;
    const chain = generatorInput(path, sets);
    if (chain === "catalog") return "catalog";
    if (chain === "ui") ui = true;
  }
  return ui ? "ui" : undefined;
}

/** Input sets with nothing recorded: before the first child reports, every file is unknown. */
export function emptyInputSets() {
  return {
    known: false,
    loaded: new Set(),
    units: new Map(),
    shell: new Set(),
    tooling: new Set(),
    generators: { catalog: new Set(), ui: new Set() },
    ssr: false,
  };
}
