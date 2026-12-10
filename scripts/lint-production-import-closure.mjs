#!/usr/bin/env node
/**
 * Production import boundary guard.
 *
 * This is an import-graph check, not a source-text check. It parses executable
 * import/export/require edges, resolves their targets, and walks the reachable
 * repository-local closure from every package's `src` and `dogfood` subtree.
 * A fixture path held as ordinary data is therefore
 * invisible to the lint, while the same text in an import specifier is an edge.
 *
 * Usage:
 *   node scripts/lint-production-import-closure.mjs --check
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "@typescript/typescript6";
import { CORE_BRIDGE_PACKAGE_MODE, coreBridgePackageLayoutFailures } from "./test-select.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = resolve(SCRIPT_DIR, "..");
/** Fork is a closure boundary: internals are upstream names, owned by solid-kernel-vendor check. */
const FORK_ROOT = "packages/solid-kernel";
const SOURCE_EXTENSIONS = new Set([".cjs", ".cts", ".js", ".jsx", ".mjs", ".mts", ".ts", ".tsx"]);
const NODE_BUILTINS = new Set(
  builtinModules.map((specifier) =>
    specifier.startsWith("node:") ? specifier.slice("node:".length) : specifier,
  ),
);
/**
 * Modules the Cloudflare Workers runtime provides, as Node provides its builtins: no package
 * declares or resolves them. Name each one; a `cloudflare:` specifier not listed stays red.
 */
const WORKERS_RUNTIME_MODULES = new Set(["cloudflare:workers"]);
const EXTERNAL_DEPENDENCY_FIELDS = ["dependencies", "optionalDependencies", "peerDependencies"];

/** No production package may import evaluation source. */
export const ALLOWED_PRODUCTION_EVAL_EDGES = [];

/**
 * Non-literal import sites the closure admits it cannot resolve.
 *
 * Same shape and same reasoning as ALLOWED_PRODUCTION_EVAL_EDGES: an
 * importer/expression pair, never a file-wide or kind-wide waiver. The key is
 * the printed argument text, so an entry survives line churn while a second
 * non-literal call in the same file — or this same call re-pointed at a
 * different helper — is still red.
 *
 * READ THIS BEFORE ADDING A ROW. Every other exception in this file narrows a
 * *known* edge; these rows are different in kind, because there is no target to
 * inspect. A waived site is a genuine hole: whatever the specifier names at
 * runtime, and everything it transitively imports, is invisible to this lint.
 * That is admissible only when the target cannot be known statically at all —
 * an operator-supplied plug point — and the row must name what bounds it at
 * runtime instead. This includes manifest-named, immutable shell assets served
 * from a closed route map. It is never a way to quiet a specifier that could
 * have been a literal.
 */
export const ALLOWED_UNRESOLVABLE_IMPORT_SITES = [
  {
    importer: "packages/browser-runtime/src/node/host/network.ts",
    unresolvedKind: "dynamic import",
    expression: "`${base}/full.js`",
    reason:
      "the embedder-selected Epoxy provider at NodeWorkerOptions.epoxyBase; Karst supplies its " +
      "pinned image provider. The loaded module's closure is NOT inspected by this lint",
  },
  {
    importer: "packages/browser-runtime/src/node/guest/index.ts",
    unresolvedKind: "require",
    expression: "run.initializer.target",
    reason:
      "the embedder-selected runtime initializer, resolved by the node-worker filesystem loader; " +
      "Karst supplies the boot module from its selected runtime image. " +
      "The loaded module's closure is NOT inspected by this lint",
  },
  {
    importer: "packages/browser-shell/src/module-broker.ts",
    unresolvedKind: "dynamic import",
    expression: "url",
    reason:
      "the sole production native-import chokepoint; Task 4 admits exact authenticated " +
      "content-addressed module references through one budgeted broker before this call. " +
      "KST_CLIENT_REVISION_DELIVERY_REFUSED/KST_DYNAMIC_IMPORT_NOT_ADMITTED/KST_CLIENT_MODULE_BUDGET_EXCEEDED refuse delivery, table, or budget failures before execution. " +
      "The loaded module's closure is NOT inspected by this lint",
  },
  {
    importer: "packages/browser-shell/src/project-shell-module-loader.ts",
    unresolvedKind: "dynamic import",
    expression: "path",
    reason:
      "the browser shell accepts only its content-addressed JavaScript asset path, " +
      "and ProjectShellAssets serves only paths in its frozen manifest. " +
      "The loaded module's closure is NOT inspected by this lint",
  },
  {
    importer: "packages/browser-shell/src/project-shell-module-loader.ts",
    unresolvedKind: "dynamic import",
    expression: "url",
    reason:
      "The shell loads the release partition's Helm root and base runtime " +
      "from service-provided content-addressed /m/ URLs; loadProjectHelmPanel validates both " +
      "URL shapes and shellPanelLibraryV1 supplies the closed module map. " +
      "The loaded module's closure is NOT inspected by this lint",
  },
  {
    importer: "packages/project-service/src/pi-worker.ts",
    unresolvedKind: "dynamic import",
    expression: "extensionUrl",
    reason:
      "Karst's Pi extension entry, the Helm launch port's piExtensionPath: the release's " +
      "dist/karst-mcp.js beside the service (pi-mcp-extension in release-input-census.json) " +
      "or the checkout's pi-mcp-extension.ts in a source run. " +
      "The loaded module's closure is NOT inspected by this lint",
  },
  {
    importer: "packages/project-service/src/native-project-service.ts",
    unresolvedKind: "dynamic import",
    expression: "url",
    reason:
      "the CLI's export port module, NodeProjectServiceDependencies.exporterModule: the release's " +
      "dist/karst-export.js beside the CLI (project-export in release-input-census.json) or the " +
      "checkout's release-export.ts; a module URL, so a `worker`-mode Worker receives it as data. " +
      "The loaded module's closure is NOT inspected by this lint",
  },
  {
    importer: "packages/project-service/src/native-project-service.ts",
    unresolvedKind: "dynamic import",
    expression: "linkModule",
    reason:
      "source mode's package linker, NodeProjectServiceDependencies.sourceRuntime.linkModule: " +
      "tools/karst-source.mjs passes the checkout's packages/karst/scripts/source-project-packages.mjs; " +
      "a release never sets it. A module URL, so a `worker`-mode Worker receives it as data. " +
      "The loaded module's closure is NOT inspected by this lint",
  },
  {
    importer: "packages/project-service/src/library-partition-store.ts",
    unresolvedKind: "dynamic import",
    expression: "runtimeAuthority.libraryPartitionStore",
    reason:
      "the test seam InstalledKarstRuntimeAuthority.libraryPartitionStore, from " +
      "NodeProjectServiceDependencies.installedLibraryPartitionStore: only test fixtures set it, " +
      "to test/library-partition-test-store.ts; a release never sets it. A module URL, as " +
      "linkModule is. The loaded module's closure is NOT inspected by this lint",
  },
  {
    importer: "packages/project-service/src/pi-library.ts",
    unresolvedKind: "dynamic import",
    expression: "dispatcherUrl",
    reason:
      "Pi's dist/core/http-dispatcher.js inside the pinned Pi package, resolved beside its index " +
      "(import.meta.resolve), because Pi's exports map names only the index; Pi's CLI applies it " +
      "before a session. The loaded module's closure is NOT inspected by this lint",
  },
  // Browser runtime: these targets are pinned image payload files outside the
  // repository tree, so no literal could name them.
  {
    importer: "packages/browser-runtime/src/sqlite-worker.ts",
    unresolvedKind: "dynamic import",
    expression: "SQLITE_ENTRY",
    reason:
      "a constant URL inside the selected immutable browser runtime deployment, served read-only; " +
      "the entry is sqlite-wasm at the deployment's pinned package version. " +
      "The loaded module's closure is NOT inspected by this lint",
  },
  {
    importer: "packages/browser-runtime/src/pglite-worker.js",
    unresolvedKind: "dynamic import",
    expression: "PGLITE_ENTRY",
    reason:
      "a constant URL inside the selected immutable browser runtime deployment, served read-only; " +
      "the entry is PGlite at the deployment's pinned package version. " +
      "The loaded module's closure is NOT inspected by this lint",
  },
  {
    importer: "packages/browser-runtime/src/pglite-worker.js",
    unresolvedKind: "dynamic import",
    expression: "PGLITE_OPFS_ENTRY",
    reason:
      "a constant URL inside the selected immutable browser runtime deployment, served read-only; " +
      "the entry is PGlite's OPFS VFS at the deployment's pinned package version. " +
      "The loaded module's closure is NOT inspected by this lint",
  },
  ...["lightning", "oxide", "esbuild"].map((provider) => ({
    importer: "packages/browser-runtime/src/providers.ts",
    unresolvedKind: "require",
    expression: `join(root, "providers/${provider}.cjs")`,
    reason:
      "a provider bundle beside the selected immutable browser runtime deployment's boot config; " +
      "checkedPackageVersion pins every substitute package version before the require. " +
      "The loaded module's closure is NOT inspected by this lint",
  })),

  {
    importer: "packages/project-service/src/browser-pi-library.ts",
    unresolvedKind: "dynamic import",
    expression: "pathToFileURL(PI_LIBRARY).href",
    reason:
      "the constant Pi bundle path inside the browser runtime image, imported by the Pi Worker " +
      "and Karst's extension in it; the service installs the agent group before the Worker " +
      "starts (browser-pi-worker-platform.ts, the Helm launch's installPi). " +
      "The loaded module's closure is NOT inspected by this lint",
  },
  {
    importer: "packages/project-service/src/release-compile-cache.ts",
    unresolvedKind: "dynamic import",
    expression: "`data:text/javascript,${encodeURIComponent(entry)}`",
    reason:
      "compile-cache warming of the project's installed karst release dist files: each entry " +
      "imports COMPILE_WARM_STOP, which throws first, so linking compiles the release modules " +
      "and none of them evaluates. The loaded module's closure is NOT inspected by this lint",
  },
  {
    importer: "packages/project-service/src/release-compile-cache.ts",
    unresolvedKind: "dynamic import",
    expression: "pathToFileURL(file).href",
    reason:
      "compile-cache warming of the CommonJS packages every start loads (START_DEPENDENCIES), " +
      "each resolved from the project's installed karst release as the start resolves it, and " +
      "evaluated so their require closures compile. The loaded module's closure is NOT inspected " +
      "by this lint",
  },
  {
    importer: "packages/db/src/shape/standalone-migration.ts",
    unresolvedKind: "dynamic import",
    expression: "pathToFileURL(path).href",
    reason:
      "the standalone export's schema module, emitted by emitCollectionSchemaModule or " +
      "emitSqliteCollectionSchemaModule and written to a fresh temporary file; its only imports " +
      "are drizzle-orm and drizzle-orm/pg-core or drizzle-orm/sqlite-core, rewritten to drizzleOrmModuleUrl. The loaded module's closure is NOT inspected by this lint",
  },
  {
    importer: "packages/os/src/browser-sqlite.ts",
    unresolvedKind: "dynamic import",
    expression: 'pathToFileURL(join(packageRoot, "dist", "index.mjs")).href',
    reason:
      "the SQLite substitute in the selected immutable browser runtime deployment; the import " +
      "follows the check that its package version equals the boot config's pin. " +
      "The loaded module's closure is NOT inspected by this lint",
  },
];

/**
 * Relative specifiers that resolve into a sibling workspace package.
 *
 * A production module reaches another package through its package name, so the target's
 * `exports` map is its whole interface and its export conditions apply. A relative path into
 * a sibling bypasses both (lint-package-cycles still counts it as an edge). A row names an importer (a
 * file, or a directory ending in `/`) and the target package directory it may reach this way.
 * A row nothing exercises is stale.
 */
export const ALLOWED_CROSS_PACKAGE_RELATIVE_EDGES = [
  {
    importer: "packages/karst/src/exports/",
    target: "*",
    reason:
      "the release bundles private workspace source into the published `karst` package, which " +
      "names no @karst/* specifier (release-input-census oldSpellings)",
  },
  {
    importer: "packages/browser-runtime/src/preview-service-worker.js",
    target: "packages/os",
    reason:
      "served unbundled to the browser; preview-host-files.ts inlines this exact browser layout " +
      "import when it serves the worker",
  },
  {
    importer: "packages/browser-runtime/web/export-zip.d.ts",
    target: "packages/project-service",
    reason:
      "types of the page's export zip module, which origins.ts serves unbundled from " +
      "project-service's source (HOST_ASSET_FILES export-zip.js); project-service depends on " +
      "browser-runtime, so a package-name import would be a production package cycle",
  },
  {
    importer: "packages/helm/src/panel/settings-panel.tsx",
    target: "packages/client-runtime",
    reason:
      "`karst/helm/panel` exports mountSettingsPanel, whose options name karstbox-bridge types; " +
      "the release declaration emit inlines them only through a relative import, because a " +
      "published declaration may name no private @karst/* package",
  },
];

/**
 * `@karst/<pkg>/internal/*` exports and the packages that may import them.
 *
 * An internal export mints authority its package does not hand out through its ordinary
 * interface; only the named owner composes it. Any other production importer fails, and a row
 * nothing imports is stale.
 */
export const INTERNAL_EXPORT_CONSUMERS = [
  {
    specifier: "@karst/authoring/internal/accepted-history-recovery",
    importers: ["packages/project-service"],
    reason: "read-only accepted-history open and browser journal recovery for the project service",
  },
  {
    specifier: "@karst/style-engine/internal/cold-style-authority",
    importers: ["packages/project-service"],
    reason: "only an authority acquired by the installed-dependency owner can mint style trust",
  },
];

/**
 * Source subtrees that are not production modules although they sit under `src`: authoring
 * material that no runtime loads. A row names a directory and the extension it covers; its files
 * are not production roots. They are still walked if production code imports one, so an import of
 * an excluded file is a failure like any other unresolved edge. A row that excludes no file is
 * stale.
 */
export const AUTHORING_ONLY_SOURCE_SUBTREES = [
  {
    directory: "packages/catalog/src/templates",
    extension: ".tsx",
    reason:
      "`karst/templates` library template modules (NF/template authoring plan §3.7): authoring " +
      "material written against the public `karst/*` specifiers a filled program keeps. They are " +
      "never executed or bundled; the build normalizes and prepares them into tables.gen.ts, which " +
      "stays a production root",
  },
  {
    directory: "packages/catalog/src/vendor/tweakcn",
    extension: ".ts",
    reason:
      "tweakcn's theme presets, vendored verbatim: `scripts/gen-catalog-themes.mts` reads them as " +
      "data and writes the catalog theme files; no runtime imports them",
  },
];

/**
 * Crypto primitives: every module the closure reaches imports
 * `node:crypto`, `crypto`, `hash-wasm` or `@noble/*` (any subpath) only from inside
 * CRYPTO_PACKAGE_SOURCE. `@karst/crypto` selects the Node or browser binding; a direct import
 * elsewhere pins one platform's implementation into code the other runs. Type-only edges are
 * erased and load nothing, so they are not refused.
 */
const CRYPTO_PACKAGE_SOURCE = "packages/crypto/src/";

/**
 * Node-only build scripts that production code loads to build the browser image or a release on
 * the build host. They keep node:crypto and are a closure boundary: the
 * lint records reaching one but does not inspect or follow its imports, which belong to the build
 * tooling (packages/karst/scripts/*), not to what ships. One row per file, no globs. A row is
 * stale unless the closure reaches its file and that file imports a crypto module directly.
 */
export const NODE_BUILD_SCRIPT_BOUNDARIES = [
  {
    importer: "packages/browser-runtime/scripts/build-payload.mjs",
    reason:
      "builds the browser runtime payload archive on the Node build host (SHA-256 tree and archive " +
      "digests, SHA-512 npm integrity); image.ts loads it on Node only to build or identify the payload",
  },
];

/**
 * Exact importers outside CRYPTO_PACKAGE_SOURCE that may import a crypto module directly; the
 * closure still follows their imports. A row names one file, never a directory. A row whose file
 * the closure does not reach, or reaches without a refused crypto import, is stale.
 */
export const ALLOWED_CRYPTO_IMPORTERS = [
  // browser-node implements `node:crypto` for guest code (third-party packages such as Pi run in
  // the sandbox and call it). Upstream Node's lib/crypto runs over this JS `internalBinding('crypto')`,
  // which is built on @noble by design. It is the guest platform, not a Karst call site, and
  // the plan keeps it out of scope. Only the binding imports @noble: the `node:crypto` module itself
  // (src/node/guest/builtins/crypto.ts) reaches it through `node-core:crypto` and has no row.
  {
    importer: "packages/browser-runtime/src/node/guest/node-core/internal-binding/crypto.ts",
    reason:
      "browser-node's pure-JS internalBinding('crypto') under the emulated node:crypto guest module",
  },
  // Passwords hash with Node's native argon2id, which has no browser binding, so it cannot be a
  // function of @karst/crypto. `@karst/auth` runs only in the native project service.
  {
    importer: "packages/auth/src/password-hash.ts",
    reason: "the password hashing seam over node:crypto's argon2id",
  },
];

/**
 * Pi in the project service: the service's main isolate loads no Pi; Pi runs only in the Pi
 * Worker. Inside PI_SERVICE_SOURCES, a module imports `@earendil-works/*` or a PI_LOADER_MODULES module
 * (which load Pi) only if an ALLOWED_PI_IMPORTERS row names it: the Pi Worker's modules, natively
 * and in the browser image. Type-only edges are erased and load nothing, so they are not refused.
 */
const PI_SERVICE_SOURCES = ["packages/project-service/src/", "packages/classifier/src/"];
const PI_LOADER_MODULES = new Set([
  "packages/project-service/src/pi-library.ts",
  "packages/project-service/src/browser-pi-library.ts",
  "packages/project-service/src/pi-service-operations.ts",
  "packages/project-service/src/pi-worker.ts",
  "packages/project-service/src/agent-provider-exports.ts",
]);

/**
 * Exact project-service modules that may load Pi. One row per file. A row whose file the closure
 * does not reach, or reaches without an import of Pi or a PI_LOADER_MODULES module, is stale.
 */
export const ALLOWED_PI_IMPORTERS = [
  {
    importer: "packages/project-service/src/pi-library.ts",
    reason: "Pi's library loader; the browser image replaces it with browser-pi-library.ts",
  },
  {
    importer: "packages/project-service/src/pi-worker.ts",
    reason:
      "the Pi Worker's entry, natively and in the browser image: Helm conversations and the " +
      "service's Pi calls",
  },
  {
    importer: "packages/project-service/src/pi-service-operations.ts",
    reason: "the service's Pi calls, run in the Pi Worker",
  },
  {
    importer: "packages/project-service/src/agent-provider-exports.ts",
    reason: "importPiLibrary for Karst's Pi extension, which runs inside Pi",
  },
];

/**
 * Serving's closure: the modules serving loads from its entry. Authoring is moving into its own
 * Worker, so an authoring failure and
 * authoring's memory stay off serving only if serving loads no `@karst/authoring` module. Value
 * edges only (static, dynamic and `require`); a type-only edge loads nothing.
 */
export const SERVING_ENTRY = "packages/project-service/src/compose-serving.ts";
const SERVING_EXCLUDED_SOURCE = "packages/authoring/";

const PS = "packages/project-service/src/";
const AS = "packages/authoring-surface/src/";
const CL = "packages/classifier/src/";
const AU = "packages/authoring/src/";
const WIRE = "wire facade: snapshot and change codecs";
const METADATA = "wire facade: history metadata parsers";

/**
 * Serving's edges into `@karst/authoring` as of the ratchet (the authoring Stage 2 plan, B4 and
 * G12): an edge from a module outside SERVING_EXCLUDED_SOURCE into it, keyed on the importing file
 * and the authoring module. A new edge fails with its import chain; a row no edge uses is stale, so
 * the list only shrinks. Before B9 it holds only named wire facades, or the rest go to `[HUMAN]`.
 */
export const ALLOWED_SERVING_AUTHORING_EDGES = [
  [`${AS}agent-prompt-compiler.ts`, "project-authoring-wire.ts", WIRE],
  [`${AS}patch-envelope-v1.ts`, "project-authoring-wire.ts", WIRE],
  [`${AS}patch-source-observation.ts`, "project-authoring-wire.ts", WIRE],
  [`${AS}reprint-contract.ts`, "project-authoring-wire.ts", WIRE],
  [`${AS}source-authoring-requests-v3.ts`, "project-authoring-wire.ts", WIRE],
  [`${AS}source-target-contract.ts`, "project-authoring-wire.ts", WIRE],
  [`${PS}control-protocol.ts`, "project-authoring-wire.ts", WIRE],
  [`${CL}page-context-host.ts`, "project-authoring-wire.ts", WIRE],
  [`${AS}authoring-results-v2.ts`, "project-history-metadata.ts", METADATA],
  [`${AS}authoring-results-v3.ts`, "project-history-metadata.ts", METADATA],
  [`${AS}project-history-contract.ts`, "project-history-metadata.ts", METADATA],
  [`${AS}reprint-contract.ts`, "project-history-metadata.ts", METADATA],
  [`${AS}source-format-adapters.ts`, "project-history-metadata.ts", METADATA],
  [`${AS}source-target-tools.ts`, "project-history-metadata.ts", METADATA],
  [`${PS}control-protocol.ts`, "project-history-metadata.ts", METADATA],
  [`${PS}program-records.ts`, "project-history-metadata.ts", METADATA],
  [`${PS}program-store.ts`, "project-history-metadata.ts", METADATA],
].map(([importer, target, reason]) => ({ importer, target: `${AU}${target}`, reason }));

/**
 * Authoring's isolate: the `worker` boundary mode's Worker entry (authoring Stage 2, B6, B3d and
 * G7). `PiWorkerHost` (`pi-service.ts`) is a per-isolate singleton, so an authoring isolate that
 * used it would start a second Pi Worker: authoring reaches Pi only through serving's ports, and
 * its closure loads no AUTHORING_FORBIDDEN module. The walk does not enter AUTHORING_CUT:
 * `runtime.ts` imports serving's composition dynamically for `direct` and `loopback` mode only,
 * and a Worker never takes that edge. Value edges only, as for serving.
 */
export const AUTHORING_ENTRY = "packages/project-service/src/authoring-worker.ts";
const AUTHORING_CUT = new Set(["packages/project-service/src/same-thread-boundary.ts"]);
const AUTHORING_FORBIDDEN = new Set(["packages/project-service/src/pi-service.ts"]);

/**
 * The main thread's closure in the `worker` boundary mode: `karst start`'s path from the command
 * through `node-project-service.ts` to `serving-thread.ts`. Value edges only. The walk does not
 * take the MAIN_SKIPPED_EDGES, each an exact importer and target that a `worker` mode main thread
 * never loads; another importer of the same target is walked, and a row no edge uses is stale.
 */
export const MAIN_ENTRY = "packages/cli/src/project/commands.ts";
export const MAIN_SKIPPED_EDGES = [
  {
    importer: "packages/project-service/src/node-project-service.ts",
    target: "packages/project-service/src/native-project-service.ts",
    reason: "the dispatcher's direct and loopback branch",
  },
];
/** The compile stack: the packages that check, normalize, compile and interpret project source. */
const COMPILE_STACK_SOURCES = [
  "packages/authoring/",
  "packages/client-compiler/",
  "packages/nf-effects/",
  "packages/nf-interpreter/",
  "packages/nf-transform/",
  "packages/style-engine/",
  "packages/ts-checker/",
];
const TYPESCRIPT_PACKAGE = "@typescript/typescript6";

/**
 * The main thread's compile-stack modules, counted over MAIN_ENTRY's closure. A ratchet: a count
 * above its ceiling fails, and one below it fails until the ceiling is lowered, so it only shrinks.
 * TypeScript is not a ratchet: no module of that closure may import it.
 */
export const MAIN_THREAD_RATCHET = Object.freeze({
  compileStackModules: 77,
});

const EXPRESSION_PRINTER = ts.createPrinter({ removeComments: true });

function canonical(path) {
  const absolute = resolve(path);
  return existsSync(absolute) ? realpathSync.native(absolute) : absolute;
}

/**
 * Both allow-lists above are claims about *this* repository's tree, keyed on
 * repository-relative paths. `--root` lets the closure run over some other tree,
 * and a row keyed to a path that tree never contained is not a waiver it earned
 * — nor, in the other direction, is it stale. Applying the repository's rows to
 * a foreign root is a category error, and the bidirectional staleness sweep
 * makes it a loud one: every row is unmatched by construction, so linting any
 * synthetic root reports the whole list as stale.
 *
 * So the rows apply exactly when the analyzed root is the tree this script
 * lives in — which a git worktree still is, because DEFAULT_REPO_ROOT is
 * derived from `import.meta.url` rather than a fixed path. A foreign root gets
 * no waivers, which is the fail-closed direction: its non-literal import sites
 * are reported rather than silently inheriting a permission written for a file
 * that root does not have.
 *
 * Callers that mean to probe the rows themselves — proving the key still
 * discriminates on importer, expression and kind, or that a row with no
 * matching site fails as stale — pass the lists explicitly against a synthetic
 * tree they control. That is a deliberate act, not a default.
 */
function repositoryAllowlists(repoRoot) {
  const applies = repoRoot === canonical(DEFAULT_REPO_ROOT);
  return {
    evalEdges: applies ? ALLOWED_PRODUCTION_EVAL_EDGES : [],
    unresolvableSites: applies ? ALLOWED_UNRESOLVABLE_IMPORT_SITES : [],
    crossPackageRelative: applies ? ALLOWED_CROSS_PACKAGE_RELATIVE_EDGES : [],
    internalExports: applies ? INTERNAL_EXPORT_CONSUMERS : [],
    authoringOnly: applies ? AUTHORING_ONLY_SOURCE_SUBTREES : [],
    cryptoImporters: applies ? ALLOWED_CRYPTO_IMPORTERS : [],
    piImporters: applies ? ALLOWED_PI_IMPORTERS : [],
    buildScripts: applies ? NODE_BUILD_SCRIPT_BOUNDARIES : [],
    servingEntry: applies ? SERVING_ENTRY : undefined,
    servingAuthoringEdges: applies ? ALLOWED_SERVING_AUTHORING_EDGES : [],
    authoringEntry: applies ? AUTHORING_ENTRY : undefined,
    mainEntry: applies ? MAIN_ENTRY : undefined,
    nodeWorkerBuild: applies,
    packageMode: applies ? CORE_BRIDGE_PACKAGE_MODE : undefined,
  };
}

function repoPath(repoRoot, path) {
  return relative(repoRoot, path).split(sep).join("/");
}

function isWithin(parent, candidate) {
  const child = relative(parent, candidate);
  return child === "" || (!child.startsWith(`..${sep}`) && child !== ".." && !isAbsolute(child));
}

function walkSourceFiles(directory) {
  if (!existsSync(directory)) return [];
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkSourceFiles(path));
    } else if (entry.isFile() && SOURCE_EXTENSIONS.has(extname(entry.name))) {
      files.push(canonical(path));
    }
  }
  return files;
}

function authoringOnlyRow(authoringOnly, repoRoot, file) {
  const rel = repoPath(repoRoot, file);
  return authoringOnly.find(
    (row) => rel.startsWith(`${row.directory}/`) && extname(rel) === row.extension,
  );
}

/** A Storybook story beside its component: evaluation material, built only by the Storybook config. */
function isStoryModule(rel) {
  return /^packages\/.+\.stories\.[cm]?[jt]sx?$/.test(rel);
}

function productionRoots(repoRoot, authoringOnly = []) {
  const packages = join(repoRoot, "packages");
  if (!existsSync(packages)) return { roots: [], excluded: [] };
  const roots = [];
  const excluded = [];
  for (const entry of readdirSync(packages, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    for (const subtree of ["src", "dogfood"]) {
      for (const file of walkSourceFiles(join(packages, entry.name, subtree))) {
        if (isStoryModule(repoPath(repoRoot, file))) continue;
        const row = authoringOnlyRow(authoringOnly, repoRoot, file);
        if (row === undefined) roots.push(file);
        else excluded.push({ file: repoPath(repoRoot, file), row });
      }
    }
  }
  return { roots: [...new Set(roots)].sort(), excluded };
}

function staticSpecifiers(source, filename) {
  const kind =
    filename.endsWith(".tsx") || filename.endsWith(".jsx")
      ? ts.ScriptKind.TSX
      : filename.endsWith(".js") ||
          filename.endsWith(".jsx") ||
          filename.endsWith(".mjs") ||
          filename.endsWith(".cjs")
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;
  const file = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, kind);
  const specifiers = [];
  const lineOf = (node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  // `typeOnly` marks an edge the compiler erases (`import type`, `export type`, `import("m").T`):
  // it reads declarations and never loads the module at runtime.
  const addLiteral = (node, typeOnly = false) => {
    if (node !== undefined && ts.isStringLiteralLike(node)) {
      specifiers.push({
        specifier: node.text,
        line: lineOf(node),
        typeOnly,
      });
    }
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) {
      addLiteral(node.moduleSpecifier, node.importClause?.isTypeOnly === true);
    } else if (ts.isExportDeclaration(node)) {
      addLiteral(node.moduleSpecifier, node.isTypeOnly);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      addLiteral(node.argument.literal, true);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      addLiteral(node.moduleReference.expression, node.isTypeOnly);
    } else if (ts.isCallExpression(node)) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
      if (isDynamicImport || isRequire) {
        const argument = node.arguments[0];
        if (argument !== undefined && ts.isStringLiteralLike(argument)) {
          addLiteral(argument);
        } else {
          specifiers.push({
            specifier: undefined,
            line: lineOf(node),
            unresolvedKind: isDynamicImport ? "dynamic import" : "require",
            // Canonically *printed* argument, not raw source text: an
            // allow-list entry is keyed on this, and the repo has no formatter,
            // so keying on the source spelling would make an unrelated
            // reformat red. Printing normalizes line breaks, indentation and
            // trailing commas while keeping the expression itself — a
            // *different* non-literal call in the same file still differs.
            expression:
              argument === undefined
                ? ""
                : EXPRESSION_PRINTER.printNode(ts.EmitHint.Expression, argument, file)
                    .replace(/\s+/g, " ")
                    .trim(),
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return specifiers;
}

const RESOLUTION_OPTIONS = {
  allowJs: true,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  resolveJsonModule: true,
};

/** tsconfig dir -> `{ baseUrl, paths }`, or `undefined` when that package declares no `paths`. */
const TSCONFIG_PATHS = new Map();

/**
 * The nearest enclosing package tsconfig's `paths`, so an alias specifier resolves here exactly as
 * it does under `tsc`. `@karst/catalog` maps `~/*` -> `./src/solid/*` (the copied solid-ui tree
 * keeps upstream's `~/`-rooted imports); without this the alias reads as an undeclared EXTERNAL
 * package and every one of the tree's 211 `~/…` edges is a finding. Deriving the mapping from the
 * same tsconfig the compiler reads is what keeps this lint from drifting out of step with it.
 */
function tsconfigPathsFor(importer) {
  let dir = dirname(importer);
  for (;;) {
    if (TSCONFIG_PATHS.has(dir)) return TSCONFIG_PATHS.get(dir);
    const manifest = join(dir, "package.json");
    if (existsSync(manifest)) {
      let entry;
      const config = join(dir, "tsconfig.json");
      if (existsSync(config)) {
        try {
          const paths = JSON.parse(readFileSync(config, "utf8"))?.compilerOptions?.paths;
          // `paths` without `baseUrl` is resolved by tsc relative to the tsconfig's own directory.
          if (paths && Object.keys(paths).length > 0) entry = { baseUrl: dir, paths };
        } catch {
          entry = undefined; // an unreadable tsconfig is not this lint's failure to report
        }
      }
      TSCONFIG_PATHS.set(dir, entry);
      return entry;
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** Does `specifier` match one of the configured `paths` patterns? */
function matchesConfiguredPath(specifier, paths) {
  for (const pattern of Object.keys(paths)) {
    const star = pattern.indexOf("*");
    if (star < 0) {
      if (specifier === pattern) return true;
      continue;
    }
    const head = pattern.slice(0, star);
    const tail = pattern.slice(star + 1);
    if (
      specifier.length >= head.length + tail.length &&
      specifier.startsWith(head) &&
      specifier.endsWith(tail)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * TypeScript resolves `./x.mjs` to a sibling `x.d.mts` when one exists, and a hand-written
 * declaration has no runtime imports. A value edge (static or dynamic) loads the `.mjs`, so the
 * closure walks that file; a type-only edge reads only the declaration and stays on it.
 * `packages/browser-runtime/src/image.ts` imports `../scripts/build-payload.mjs` both ways.
 */
function runtimeModuleFor(resolved, typeOnly) {
  if (typeOnly || !resolved.endsWith(".d.mts")) return resolved;
  const runtime = resolved.slice(0, -".d.mts".length) + ".mjs";
  return existsSync(runtime) ? runtime : resolved;
}

function resolveSpecifier(specifier, importer, typeOnly = false) {
  // Only a specifier that MATCHES a configured pattern gets the paths-aware options. Handing
  // `baseUrl` to every lookup would let a bare `foo` resolve against the package root and mask an
  // undeclared dependency — the exact class of finding this lint exists to make.
  let options = RESOLUTION_OPTIONS;
  const configured = tsconfigPathsFor(importer);
  if (configured !== undefined && matchesConfiguredPath(specifier, configured.paths)) {
    options = { ...RESOLUTION_OPTIONS, baseUrl: configured.baseUrl, paths: configured.paths };
  }
  const resolved = ts.resolveModuleName(specifier, importer, options, ts.sys).resolvedModule
    ?.resolvedFileName;
  if (resolved === undefined) return undefined;
  const sourceSibling = resolved.endsWith(".d.ts")
    ? resolved.slice(0, -".d.ts".length) + ".ts"
    : runtimeModuleFor(resolved, typeOnly);
  return canonical(existsSync(sourceSibling) ? sourceSibling : resolved);
}

function resolveRepositoryStaticAsset(repoRoot, specifier, importer) {
  if (!specifier.startsWith(".") || extname(specifier) !== ".css") return undefined;
  const target = canonical(resolve(dirname(importer), specifier));
  if (!isWithin(repoRoot, target) || !existsSync(target) || !statSync(target).isFile()) {
    return undefined;
  }
  return target;
}

/**
 * The browser-node build resolver first selects an ordinary local override, then Node's pinned
 * source archive. The archive is an external build input, like an installed npm dependency: this
 * gate walks local overrides, while the build resolves and rejects unsupported external paths.
 * No source download or native compilation belongs in this static gate.
 */
function nodeWorkerBuildResolver(repoRoot, enabled) {
  if (!enabled) return () => undefined;
  const packageRoot = join(repoRoot, "packages/browser-runtime");
  const workerRoot = join(packageRoot, "src/node/guest");
  const overrideRoot = join(workerRoot, "node-core/lib");
  const pinPath = join(packageRoot, "node-pins.json");
  let pins;
  try {
    pins = JSON.parse(readFileSync(pinPath, "utf8"));
  } catch {
    /* reported at an owning edge */
  }
  const nodePin = pins?.nodeCore;
  const hasNodePin =
    nodePin?.repository === "https://github.com/nodejs/node.git" &&
    /^[0-9a-f]{40}$/u.test(nodePin?.commit ?? "") &&
    /^[0-9a-f]{64}$/u.test(nodePin?.archiveSha256 ?? "") &&
    typeof nodePin?.archiveUrl === "string" &&
    nodePin.archiveUrl.startsWith("https://nodejs.org/");
  return (specifier, importer) => {
    if (!isWithin(workerRoot, importer)) return undefined;
    const explicit = specifier.startsWith("node-core:");
    const request = explicit
      ? specifier.slice("node-core:".length)
      : specifier.startsWith("node:")
        ? specifier.slice("node:".length)
        : specifier;
    // The build handles internal/fs and internal/deps explicitly; its other bare Node/internal
    // names are relaxed only inside the runtime override tree.
    const explicitInternal =
      specifier.startsWith("internal/fs/") || specifier.startsWith("internal/deps/");
    if (
      !explicit &&
      !explicitInternal &&
      !(
        isWithin(overrideRoot, importer) &&
        (NODE_BUILTINS.has(request) || request.startsWith("internal/"))
      )
    )
      return undefined;
    if (
      !request
        .split("/")
        .every((part) => /^[A-Za-z0-9_.-]+$/u.test(part) && part !== "." && part !== "..")
    )
      return { failure: `invalid node-worker Node source request ${JSON.stringify(request)}` };
    const local = specifier.startsWith("internal/deps/")
      ? undefined
      : resolveSpecifier(join(overrideRoot, request), importer);
    // An override importing its own bare name intentionally falls through to the npm polyfill.
    if (local === importer && !explicit) return undefined;
    if (local !== undefined) return { target: local };
    return hasNodePin
      ? { external: nodePin }
      : { failure: "the node-worker Node source input has no valid node-pins.json identity" };
  };
}

/** `solid-js`, `solid-js/*`, or `@solidjs/*` — the only legal names into the fork. */
function isEcosystemForkSpecifier(specifier) {
  return (
    specifier === "solid-js" ||
    specifier.startsWith("solid-js/") ||
    specifier.startsWith("@solidjs/")
  );
}

function packageNameFromSpecifier(specifier) {
  if (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("#")) {
    return undefined;
  }
  const segments = specifier.split("/");
  if (specifier.startsWith("@")) {
    return segments.length >= 2 ? `${segments[0]}/${segments[1]}` : undefined;
  }
  return segments[0] || undefined;
}

function readPackageManifest(path) {
  if (!existsSync(path)) return undefined;
  return JSON.parse(readFileSync(path, "utf8"));
}

function workspacePackageNames(repoRoot) {
  const names = new Set();
  const packages = join(repoRoot, "packages");
  if (!existsSync(packages)) return names;
  for (const entry of readdirSync(packages, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifest = readPackageManifest(join(packages, entry.name, "package.json"));
    if (typeof manifest?.name === "string") names.add(manifest.name);
  }
  return names;
}

function workspacePackageManifests(repoRoot) {
  const manifests = {};
  const packages = join(repoRoot, "packages");
  if (!existsSync(packages)) return manifests;
  for (const entry of readdirSync(packages, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const packagePath = `packages/${entry.name}`;
    const manifest = readPackageManifest(join(packages, entry.name, "package.json"));
    if (typeof manifest?.name === "string") manifests[packagePath] = manifest.name;
  }
  return manifests;
}

function owningPackageManifest(repoRoot, importer) {
  let directory = dirname(importer);
  while (isWithin(repoRoot, directory)) {
    const path = join(directory, "package.json");
    const manifest = readPackageManifest(path);
    if (manifest !== undefined) return manifest;
    if (directory === repoRoot) break;
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return undefined;
}

function declaredExternalDependency(repoRoot, importer, packageName) {
  const owner = owningPackageManifest(repoRoot, importer);
  if (owner === undefined) return false;
  return EXTERNAL_DEPENDENCY_FIELDS.some((field) => Object.hasOwn(owner[field] ?? {}, packageName));
}

function classifyUnresolvedSpecifier(repoRoot, importer, specifier, workspacePackages) {
  const builtin = specifier.startsWith("node:") ? specifier.slice("node:".length) : specifier;
  if (NODE_BUILTINS.has(builtin)) return { kind: "node-builtin" };
  if (WORKERS_RUNTIME_MODULES.has(specifier)) return { kind: "workers-builtin" };

  const packageName = packageNameFromSpecifier(specifier);
  if (packageName === undefined) return { kind: "repository-local" };
  if (workspacePackages.has(packageName)) return { kind: "workspace" };

  if (declaredExternalDependency(repoRoot, importer, packageName)) {
    return { kind: "declared-external" };
  }
  return { kind: "undeclared-external", packageName };
}

function isProductionModule(repoRoot, file) {
  const rel = repoPath(repoRoot, file);
  if (isStoryModule(rel)) return false;
  return (
    /^packages\/[^/]+\/(?:src|dogfood)\//.test(rel) ||
    /^packages\/browser-runtime\/browser-node\/(?:src|dogfood)\//.test(rel)
  );
}

/** Test and evaluation code: package `test/` trees, `*.stories.*` files and repository-only `tools/`. */
function isEvaluationOwned(repoRoot, file) {
  const rel = repoPath(repoRoot, file);
  return (
    isStoryModule(rel) ||
    /^packages\/[^/]+\/test\//.test(rel) ||
    rel.startsWith("packages/browser-runtime/test/") ||
    rel.startsWith("tools/")
  );
}

const FINAL_OWNER_ALLOWED_WORKSPACE_TARGETS = new Map([
  ["@karst/atlas", new Set(["@karst/atlas", "@karst/crypto"])],
]);
const PACKAGE_DEPENDENCY_FIELDS = [...EXTERNAL_DEPENDENCY_FIELDS, "devDependencies"];

function finalOwnerDirectionFailure(repoRoot, importer, target, packageMode) {
  if (packageMode !== "post-move") return undefined;
  const importerOwner = owningPackageManifest(repoRoot, importer)?.name;
  const targetOwner = owningPackageManifest(repoRoot, target)?.name;
  if (typeof importerOwner !== "string" || typeof targetOwner !== "string") {
    return undefined;
  }
  const allowed = FINAL_OWNER_ALLOWED_WORKSPACE_TARGETS.get(importerOwner);
  return allowed !== undefined && !allowed.has(targetOwner)
    ? `forbidden package direction ${importerOwner} -> ${targetOwner}`
    : undefined;
}

function finalOwnerManifestFailures(repoRoot, packageMode, workspacePackages) {
  if (packageMode !== "post-move") return [];
  const failures = [];
  const packages = join(repoRoot, "packages");
  if (!existsSync(packages)) return failures;
  for (const entry of readdirSync(packages, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifestPath = join(packages, entry.name, "package.json");
    const manifest = readPackageManifest(manifestPath);
    const owner = manifest?.name;
    const allowed = FINAL_OWNER_ALLOWED_WORKSPACE_TARGETS.get(owner);
    if (allowed === undefined) continue;
    for (const field of PACKAGE_DEPENDENCY_FIELDS) {
      for (const dependency of Object.keys(manifest[field] ?? {}).sort()) {
        if (workspacePackages.has(dependency) && !allowed.has(dependency)) {
          failures.push(
            `${repoPath(repoRoot, manifestPath)} declares forbidden package dependency ` +
              `${owner} -> ${dependency} in ${field}`,
          );
        }
      }
    }
  }
  return failures;
}

/** `packages/<name>` for a repository path inside a workspace package, else undefined. */
function packageDirOf(rel) {
  const match = /^(packages\/[^/]+)\//.exec(rel);
  return match?.[1];
}

function allowedCrossPackageRelativeEdge(allowlists, importerPath, targetPackage) {
  return (allowlists.crossPackageRelative ?? []).find(
    (row) =>
      (row.importer.endsWith("/")
        ? importerPath.startsWith(row.importer)
        : importerPath === row.importer) &&
      (row.target === "*" || row.target === targetPackage),
  );
}

function isTypescriptSpecifier(specifier) {
  return specifier === TYPESCRIPT_PACKAGE || specifier.startsWith(`${TYPESCRIPT_PACKAGE}/`);
}

function isCryptoSpecifier(specifier) {
  return (
    specifier === "node:crypto" ||
    specifier === "crypto" ||
    specifier === "hash-wasm" ||
    specifier.startsWith("hash-wasm/") ||
    specifier.startsWith("@noble/")
  );
}

function allowedProductionEvalEdge(allowlists, repoRoot, importer, target) {
  const importerPath = repoPath(repoRoot, importer);
  const targetPath = repoPath(repoRoot, target);
  return allowlists.evalEdges.find(
    (edge) => edge.importer === importerPath && edge.target === targetPath,
  );
}

function allowedUnresolvableImportSite(allowlists, repoRoot, importer, edge) {
  const importerPath = repoPath(repoRoot, importer);
  return allowlists.unresolvableSites.find(
    (site) =>
      site.importer === importerPath &&
      site.unresolvedKind === edge.unresolvedKind &&
      site.expression === edge.expression,
  );
}

/**
 * Breadth-first walk from `entry` over the recorded value edges, not taking an edge for which
 * `skip(importerPath, targetPath)` holds.
 */
function walkClosure(repoRoot, entry, skip, valueEdges) {
  const start = canonical(join(repoRoot, entry));
  const parent = new Map([[start, undefined]]);
  const queue = [start];
  for (let index = 0; index < queue.length; index += 1) {
    for (const edge of valueEdges.get(queue[index]) ?? []) {
      if (parent.has(edge.target)) continue;
      if (skip(repoPath(repoRoot, queue[index]), repoPath(repoRoot, edge.target))) continue;
      parent.set(edge.target, queue[index]);
      queue.push(edge.target);
    }
  }
  /** The shortest import chain from the entry to `file`. */
  const chain = (file) => {
    const links = [];
    for (let at = file; at !== undefined; at = parent.get(at))
      links.unshift(repoPath(repoRoot, at));
    return links.join(" -> ");
  };
  return { queue, chain };
}

/**
 * Serving's closure from `entry` over the recorded value edges. An edge from a module outside
 * SERVING_EXCLUDED_SOURCE into it needs an `allowed` row, else it fails naming the shortest import
 * chain from the entry; a row no edge uses fails as stale.
 */
function servingClosure(repoRoot, entry, valueEdges, allowed) {
  const { queue, chain } = walkClosure(repoRoot, entry, () => false, valueEdges);
  const excluded = (file) => repoPath(repoRoot, file).startsWith(SERVING_EXCLUDED_SOURCE);
  const failures = [];
  const used = new Set();
  for (const importer of queue) {
    if (excluded(importer)) continue;
    const importerPath = repoPath(repoRoot, importer);
    for (const edge of valueEdges.get(importer) ?? []) {
      if (!excluded(edge.target)) continue;
      const targetPath = repoPath(repoRoot, edge.target);
      const row = allowed.find(
        (entry) => entry.importer === importerPath && entry.target === targetPath,
      );
      if (row !== undefined) {
        used.add(row);
        continue;
      }
      failures.push(
        `serving closure: ${chain(importer)}:${edge.line} imports ` +
          `${repoPath(repoRoot, edge.target)}; serving loads no @karst/authoring module`,
      );
    }
  }
  for (const row of allowed) {
    if (!used.has(row)) {
      failures.push(
        `stale serving-authoring edge: serving's closure has no edge ${row.importer} -> ` +
          `${row.target}; remove the row`,
      );
    }
  }
  return {
    modules: queue.length,
    authoringModules: queue.filter(excluded).length,
    failures,
  };
}

/**
 * Authoring's closure from `entry` over the recorded value edges, not entering `cut`: a module in
 * `forbidden` it reaches fails, naming the shortest import chain from the entry.
 */
function authoringClosure(repoRoot, entry, cut, forbidden, valueEdges) {
  const { queue, chain } = walkClosure(repoRoot, entry, (_, target) => cut.has(target), valueEdges);
  return {
    modules: queue.length,
    failures: queue
      .filter((file) => forbidden.has(repoPath(repoRoot, file)))
      .map(
        (file) =>
          `authoring closure: ${chain(file)}; authoring reaches Pi only through serving ` +
          "(PiWorkerHost is a per-isolate singleton)",
      ),
  };
}

/**
 * The main thread's closure from `entry` (MAIN_ENTRY), not taking the `skipped` edges: a module of
 * it that imports TypeScript fails with its shortest chain, and its compile-stack modules are held
 * to the `ratchet` ceiling.
 */
function mainThreadClosure(repoRoot, entry, valueEdges, typescriptImporters, ratchet, skipped) {
  const used = new Set();
  const skip = (importer, target) => {
    const row = skipped.find((entry) => entry.importer === importer && entry.target === target);
    if (row !== undefined) used.add(row);
    return row !== undefined;
  };
  const { queue, chain } = walkClosure(repoRoot, entry, skip, valueEdges);
  // A row is used when any closure edge matches it, also one whose target the walk reached first.
  for (const file of queue) {
    for (const edge of valueEdges.get(file) ?? [])
      skip(repoPath(repoRoot, file), repoPath(repoRoot, edge.target));
  }
  const counts = {
    compileStackModules: queue.filter((file) => {
      const path = repoPath(repoRoot, file);
      return COMPILE_STACK_SOURCES.some((source) => path.startsWith(source));
    }).length,
  };
  const failures = skipped
    .filter((row) => !used.has(row))
    .map(
      (row) =>
        `stale main-thread skipped edge: the main thread's closure has no edge ${row.importer} -> ` +
        `${row.target}; remove the row`,
    );
  for (const file of queue.filter((file) => typescriptImporters.has(file))) {
    failures.push(
      `main-thread closure: ${chain(file)} imports TypeScript; worker mode's main thread loads none`,
    );
  }
  for (const [key, actual] of Object.entries(counts)) {
    if (actual > ratchet[key]) {
      failures.push(
        `main-thread closure: ${actual} ${key} from ${entry}, over the ratchet's ${ratchet[key]}; ` +
          "worker mode's main thread loads no more of the compile stack",
      );
    } else if (actual < ratchet[key]) {
      failures.push(
        `stale main-thread ratchet: ${actual} ${key} from ${entry}, under ${ratchet[key]}; ` +
          `lower MAIN_THREAD_RATCHET.${key} to ${actual}`,
      );
    }
  }
  return { modules: queue.length, ...counts, failures };
}

export function checkProductionImportClosure(repoRootInput = DEFAULT_REPO_ROOT, allowlistsInput) {
  const repoRoot = canonical(repoRootInput);
  const forkRoot = canonical(join(repoRoot, FORK_ROOT));
  const allowlists = allowlistsInput ?? repositoryAllowlists(repoRoot);
  const { roots, excluded } = productionRoots(repoRoot, allowlists.authoringOnly ?? []);
  const queued = [...roots];
  const visited = new Set();
  const failures = [];
  const waivedUnresolvableSites = [];
  const usedCrossPackageRelativeRows = new Set();
  const usedInternalExportRows = new Set();
  const usedCryptoRows = new Set();
  const usedPiRows = new Set();
  /** A Pi-loading edge of a project-service module: allowed by a row, else a failure. */
  const piEdgeAllowed = (importerPath, line, what) => {
    const row = (allowlists.piImporters ?? []).find((entry) => entry.importer === importerPath);
    if (row === undefined) {
      failures.push(
        `${importerPath}:${line} imports ${what}; the service's main isolate loads no Pi, so only ` +
          "the Pi Worker's modules may (ALLOWED_PI_IMPORTERS)",
      );
      return false;
    }
    usedPiRows.add(row);
    return true;
  };
  const reachedBuildScripts = [];
  /** importer -> its resolved repository-local value edges, for the serving closure. */
  const valueEdges = new Map();
  /** Modules with a value import of TypeScript, for the main-thread closure. */
  const typescriptImporters = new Set();
  const workspacePackages = workspacePackageNames(repoRoot);
  const packageMode = allowlists.packageMode;
  const resolveBuildInput = nodeWorkerBuildResolver(repoRoot, allowlists.nodeWorkerBuild);
  const externalBuildInputs = new Map();
  let buildInputEdges = 0;
  let resolvedEdges = 0;
  let declaredExternalEdges = 0;
  let nodeBuiltinEdges = 0;
  let forkBoundaryEdges = 0;

  while (queued.length > 0) {
    const importer = queued.shift();
    if (importer === undefined || visited.has(importer)) continue;
    visited.add(importer);
    const source = readFileSync(importer, "utf8");
    const edges = staticSpecifiers(source, importer);
    const importerRel = repoPath(repoRoot, importer);
    const buildScript = (allowlists.buildScripts ?? []).find((row) => row.importer === importerRel);
    if (buildScript !== undefined) {
      reachedBuildScripts.push({
        ...buildScript,
        importsCrypto: edges.some(
          (edge) =>
            !edge.typeOnly && edge.specifier !== undefined && isCryptoSpecifier(edge.specifier),
        ),
      });
      continue;
    }
    for (const edge of edges) {
      if (edge.specifier === undefined) {
        const waived = allowedUnresolvableImportSite(allowlists, repoRoot, importer, edge);
        if (waived !== undefined) {
          waivedUnresolvableSites.push({
            ...waived,
            line: edge.line,
          });
          continue;
        }
        failures.push(
          `${repoPath(repoRoot, importer)}:${edge.line} uses a non-literal ${edge.unresolvedKind}; the import closure cannot resolve it`,
        );
        continue;
      }
      if (!edge.typeOnly && isTypescriptSpecifier(edge.specifier))
        typescriptImporters.add(importer);
      if (!edge.typeOnly && isCryptoSpecifier(edge.specifier)) {
        const importerPath = repoPath(repoRoot, importer);
        if (!importerPath.startsWith(CRYPTO_PACKAGE_SOURCE)) {
          const row = (allowlists.cryptoImporters ?? []).find(
            (entry) => entry.importer === importerPath,
          );
          if (row === undefined) {
            failures.push(
              `${importerPath}:${edge.line} imports ${edge.specifier}; crypto primitives come from ` +
                "@karst/crypto, and no ALLOWED_CRYPTO_IMPORTERS row names this file",
            );
            continue;
          }
          usedCryptoRows.add(row);
        }
      }
      if (
        !edge.typeOnly &&
        edge.specifier.startsWith("@earendil-works/") &&
        PI_SERVICE_SOURCES.some((source) => repoPath(repoRoot, importer).startsWith(source)) &&
        !piEdgeAllowed(repoPath(repoRoot, importer), edge.line, edge.specifier)
      ) {
        continue;
      }
      if (/^@karst\/[^/]+\/internal\//u.test(edge.specifier)) {
        const importerPath = repoPath(repoRoot, importer);
        const row = (allowlists.internalExports ?? []).find(
          (entry) => entry.specifier === edge.specifier,
        );
        if (row === undefined || !row.importers.includes(packageDirOf(importerPath))) {
          failures.push(
            `${importerPath}:${edge.line} imports internal export ${edge.specifier}, which ` +
              (row === undefined
                ? "no INTERNAL_EXPORT_CONSUMERS row names"
                : `only ${row.importers.join(", ")} may import`),
          );
          continue;
        }
        usedInternalExportRows.add(row);
      }
      const buildInput = resolveBuildInput(edge.specifier, importer);
      if (buildInput?.failure !== undefined) {
        failures.push(`${repoPath(repoRoot, importer)}:${edge.line} ${buildInput.failure}`);
        continue;
      }
      if (buildInput?.external !== undefined) {
        buildInputEdges += 1;
        externalBuildInputs.set(buildInput.external.commit, buildInput.external);
        continue;
      }
      const target =
        buildInput?.target ?? resolveSpecifier(edge.specifier, importer, edge.typeOnly);
      if (target === undefined) {
        const staticAsset = resolveRepositoryStaticAsset(repoRoot, edge.specifier, importer);
        if (staticAsset !== undefined) {
          resolvedEdges += 1;
          continue;
        }
        const classification = classifyUnresolvedSpecifier(
          repoRoot,
          importer,
          edge.specifier,
          workspacePackages,
        );
        if (classification.kind === "node-builtin" || classification.kind === "workers-builtin") {
          nodeBuiltinEdges += 1;
          continue;
        }
        if (classification.kind === "declared-external") {
          declaredExternalEdges += 1;
          continue;
        }
        const importerPath = repoPath(repoRoot, importer);
        if (classification.kind === "repository-local") {
          failures.push(
            `${importerPath}:${edge.line} imports unresolved repository-local specifier ${JSON.stringify(edge.specifier)}; the import closure cannot inspect its target`,
          );
        } else if (classification.kind === "workspace") {
          failures.push(
            `${importerPath}:${edge.line} imports unresolved workspace specifier ${JSON.stringify(edge.specifier)}; the import closure cannot inspect its target`,
          );
        } else {
          failures.push(
            `${importerPath}:${edge.line} imports unresolved undeclared external specifier ${JSON.stringify(edge.specifier)}; declare ${JSON.stringify(classification.packageName)} in dependencies, optionalDependencies, or peerDependencies, or make the edge resolvable`,
          );
        }
        continue;
      }
      resolvedEdges += 1;

      if (
        !edge.typeOnly &&
        PI_LOADER_MODULES.has(repoPath(repoRoot, target)) &&
        PI_SERVICE_SOURCES.some((source) => repoPath(repoRoot, importer).startsWith(source)) &&
        !piEdgeAllowed(repoPath(repoRoot, importer), edge.line, repoPath(repoRoot, target))
      ) {
        continue;
      }

      const directionFailure = finalOwnerDirectionFailure(repoRoot, importer, target, packageMode);
      if (directionFailure !== undefined) {
        failures.push(
          `${repoPath(repoRoot, importer)}:${edge.line} imports ${repoPath(repoRoot, target)} (${directionFailure})`,
        );
        continue;
      }

      // The fork boundary below owns edges into packages/solid-kernel with its own message.
      if (
        edge.specifier.startsWith(".") &&
        !target.includes(`${sep}node_modules${sep}`) &&
        !isWithin(forkRoot, target)
      ) {
        const importerPath = repoPath(repoRoot, importer);
        const importerPackage = packageDirOf(importerPath);
        const targetPackage = packageDirOf(repoPath(repoRoot, target));
        if (
          importerPackage !== undefined &&
          targetPackage !== undefined &&
          importerPackage !== targetPackage
        ) {
          const row = allowedCrossPackageRelativeEdge(allowlists, importerPath, targetPackage);
          if (row === undefined) {
            failures.push(
              `${importerPath}:${edge.line} reaches ${repoPath(repoRoot, target)} by relative path; import ` +
                `it through the package name and its exports map`,
            );
            continue;
          }
          usedCrossPackageRelativeRows.add(row);
        }
      }

      if (
        isProductionModule(repoRoot, importer) &&
        isEvaluationOwned(repoRoot, target) &&
        allowedProductionEvalEdge(allowlists, repoRoot, importer, target) === undefined
      ) {
        failures.push(
          `${repoPath(repoRoot, importer)}:${edge.line} imports evaluation-owned ${repoPath(repoRoot, target)} without a named exception`,
        );
        continue;
      }

      if (isWithin(repoRoot, target) && !target.includes(`${sep}node_modules${sep}`)) {
        // The fork's internal imports are upstream's own names (`solid-js`,
        // `@solidjs/signals`), owned by `scripts/solid-kernel-vendor.mjs check`.
        // A resolved target inside the fork, from an importer outside it, is a
        // boundary edge only when the specifier is `solid-js`, `solid-js/*`, or
        // `@solidjs/*`. Any other specifier (`@karst/solid-kernel`, a relative
        // path) is a failure — catalog source uses ecosystem names only.
        if (isWithin(forkRoot, target)) {
          if (!isWithin(forkRoot, importer) && !isEcosystemForkSpecifier(edge.specifier)) {
            failures.push(
              `${repoPath(repoRoot, importer)}:${edge.line} imports the Solid fork by a non-ecosystem specifier "${edge.specifier}"; use solid-js / @solidjs/* (ecosystem names only)`,
            );
          } else {
            forkBoundaryEdges += 1;
          }
        } else {
          queued.push(target);
          if (!edge.typeOnly) {
            if (!valueEdges.has(importer)) valueEdges.set(importer, []);
            valueEdges.get(importer).push({ target, line: edge.line });
          }
        }
      }
    }
  }

  // Bidirectional, for the same reason the gate census is: an exemption nothing
  // exercises has stopped describing the tree, and an accreting list of them
  // rots into a rubber stamp. A row whose site was removed or rewritten must be
  // deleted, not left standing as though it still covered something.
  for (const site of allowlists.unresolvableSites) {
    if (
      !waivedUnresolvableSites.some(
        (matched) =>
          matched === site ||
          (matched.importer === site.importer &&
            matched.unresolvedKind === site.unresolvedKind &&
            matched.expression === site.expression),
      )
    ) {
      failures.push(
        `stale unresolvable-import exception: ${site.importer} has no reachable non-literal ` +
          `${site.unresolvedKind} \`${site.expression}\`; remove the row`,
      );
    }
  }

  for (const row of allowlists.crossPackageRelative ?? []) {
    if (!usedCrossPackageRelativeRows.has(row)) {
      failures.push(
        `stale cross-package relative exception: ${row.importer} reaches ${row.target} by no relative ` +
          "import; remove the row",
      );
    }
  }

  for (const row of allowlists.internalExports ?? []) {
    if (!usedInternalExportRows.has(row)) {
      failures.push(
        `stale internal-export row: no production module imports ${row.specifier}; remove the row`,
      );
    }
  }

  for (const row of allowlists.cryptoImporters ?? []) {
    if (!usedCryptoRows.has(row)) {
      failures.push(
        `stale crypto-import exemption: ${row.importer} is not reached or imports none of node:crypto, ` +
          "crypto, hash-wasm or @noble/*; remove the row",
      );
    }
  }

  for (const row of allowlists.piImporters ?? []) {
    if (!usedPiRows.has(row)) {
      failures.push(
        `stale Pi-import exemption: ${row.importer} is not reached or imports neither @earendil-works/* ` +
          "nor a Pi loader module; remove the row",
      );
    }
  }

  for (const row of allowlists.buildScripts ?? []) {
    if (
      !reachedBuildScripts.some(
        (reached) => reached.importer === row.importer && reached.importsCrypto,
      )
    ) {
      failures.push(
        `stale build-script boundary: ${row.importer} is not reached or imports none of node:crypto, ` +
          "crypto, hash-wasm or @noble/*; remove the row",
      );
    }
  }

  for (const row of allowlists.authoringOnly ?? []) {
    if (!excluded.some((entry) => entry.row === row)) {
      failures.push(
        `stale authoring-only exclusion: ${row.directory} has no ${row.extension} source; remove the row`,
      );
    }
  }

  const serving =
    allowlists.servingEntry === undefined
      ? undefined
      : servingClosure(
          repoRoot,
          allowlists.servingEntry,
          valueEdges,
          allowlists.servingAuthoringEdges ?? [],
        );
  if (serving !== undefined) failures.push(...serving.failures);
  const authoring =
    allowlists.authoringEntry === undefined
      ? undefined
      : authoringClosure(
          repoRoot,
          allowlists.authoringEntry,
          AUTHORING_CUT,
          AUTHORING_FORBIDDEN,
          valueEdges,
        );
  if (authoring !== undefined) failures.push(...authoring.failures);
  const main =
    allowlists.mainEntry === undefined
      ? undefined
      : mainThreadClosure(
          repoRoot,
          allowlists.mainEntry,
          valueEdges,
          typescriptImporters,
          allowlists.mainThreadRatchet ?? MAIN_THREAD_RATCHET,
          allowlists.mainSkippedEdges ?? MAIN_SKIPPED_EDGES,
        );
  if (main !== undefined) failures.push(...main.failures);

  if (packageMode !== undefined) {
    failures.push(...finalOwnerManifestFailures(repoRoot, packageMode, workspacePackages));
    failures.push(
      ...coreBridgePackageLayoutFailures(workspacePackageManifests(repoRoot), packageMode).map(
        (failure) => `core-bridge package layout: ${failure}`,
      ),
    );
  }
  return {
    failures,
    productionModules: roots.length,
    reachableModules: visited.size,
    servingModules: serving?.modules,
    servingAuthoringModules: serving?.authoringModules,
    authoringModules: authoring?.modules,
    mainThread: main,
    resolvedEdges,
    declaredExternalEdges,
    nodeBuiltinEdges,
    buildInputEdges,
    externalBuildInputs: [...externalBuildInputs.values()],
    forkBoundaryEdges,
    packageMode,
    allowlist: allowlists.evalEdges,
    unresolvableAllowlist: allowlists.unresolvableSites,
    waivedUnresolvableSites,
    authoringOnlyModules: excluded,
    buildScriptBoundaries: reachedBuildScripts,
  };
}

export function runProductionImportClosureLint(repoRoot = DEFAULT_REPO_ROOT) {
  const result = checkProductionImportClosure(repoRoot);
  process.stdout.write(
    `lint-production-import-closure: ${result.productionModules} production module(s) · ` +
      `${result.reachableModules} reachable module(s) · ${result.resolvedEdges} resolved edge(s) · ` +
      `${result.declaredExternalEdges} unresolved declared external edge(s) · ` +
      `${result.nodeBuiltinEdges} Node or Workers builtin edge(s) · ` +
      `${result.buildInputEdges} pinned external build-input edge(s) · ` +
      `${result.forkBoundaryEdges} fork-boundary edge(s)` +
      (result.servingModules === undefined
        ? ""
        : ` · ${result.servingModules} serving module(s) from ${SERVING_ENTRY}, ` +
          `${result.servingAuthoringModules} of them in @karst/authoring`) +
      (result.mainThread === undefined
        ? ""
        : ` · ${result.mainThread.modules} main-thread module(s) from ${MAIN_ENTRY}, ` +
          `${result.mainThread.compileStackModules} in the compile stack`) +
      "\n",
  );
  for (const edge of result.allowlist) {
    process.stdout.write(`  ALLOW ${edge.importer} -> ${edge.target} — ${edge.reason}\n`);
  }
  // Printed unconditionally, including on a green run: these are the places the
  // closure stops, and a report that lists only what it inspected would read as
  // coverage it does not have.
  for (const site of result.waivedUnresolvableSites) {
    process.stdout.write(
      `  UNINSPECTED ${site.importer}:${site.line} ${site.unresolvedKind} ` +
        `\`${site.expression}\` — ${site.reason}\n`,
    );
  }
  for (const input of result.externalBuildInputs) {
    process.stdout.write(
      `  UNINSPECTED Node source ${input.commit} — ${input.archiveUrl}; ` +
        "the nested Node worker build verifies the archive and resolves these source imports\n",
    );
  }
  for (const entry of result.buildScriptBoundaries) {
    process.stdout.write(
      `  UNINSPECTED build script ${entry.importer} — ${entry.reason}; ` +
        "its imports are NOT inspected by this lint\n",
    );
  }
  for (const entry of result.authoringOnlyModules) {
    process.stdout.write(`  AUTHORING-ONLY ${entry.file} — ${entry.row.reason}\n`);
  }
  if (result.failures.length > 0) {
    for (const failure of result.failures) {
      process.stderr.write(`  FAIL ${failure}\n`);
    }
    process.stderr.write(
      `lint-production-import-closure: ${result.failures.length} import-closure failure(s)\n`,
    );
    return 1;
  }
  process.stdout.write("lint-production-import-closure: production import closure is confined.\n");
  return 0;
}

function parseCli(argv) {
  let repoRoot = DEFAULT_REPO_ROOT;
  let check = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--check") {
      check = true;
    } else if (argument === "--root") {
      const value = argv[index + 1];
      if (value === undefined) throw new Error("--root requires a path");
      repoRoot = resolve(value);
      index += 1;
    } else {
      throw new Error(`unknown argument: ${argument}`);
    }
  }
  if (!check) throw new Error("--check is required");
  if (!existsSync(repoRoot) || !statSync(repoRoot).isDirectory()) {
    throw new Error(`repository root is not a directory: ${repoRoot}`);
  }
  return repoRoot;
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = runProductionImportClosureLint(parseCli(process.argv.slice(2)));
  } catch (error) {
    process.stderr.write(
      `lint-production-import-closure: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
