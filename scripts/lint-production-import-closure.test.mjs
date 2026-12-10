#!/usr/bin/env node
/**
 * Executable checks for the production import-closure lint.
 *
 * The load-bearing ones are the discrimination cases. `ALLOWED_UNRESOLVABLE_
 * IMPORT_SITES` waives a place where the closure stops looking, so the failure
 * mode is not "the lint is red" — it is "the waiver quietly grew into a blanket
 * and nothing noticed". Every test below that names a variant exists to prove
 * one axis of the key still discriminates.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  ALLOWED_CROSS_PACKAGE_RELATIVE_EDGES,
  ALLOWED_CRYPTO_IMPORTERS,
  ALLOWED_PRODUCTION_EVAL_EDGES,
  ALLOWED_SERVING_AUTHORING_EDGES,
  ALLOWED_UNRESOLVABLE_IMPORT_SITES,
  AUTHORING_ONLY_SOURCE_SUBTREES,
  checkProductionImportClosure,
  INTERNAL_EXPORT_CONSUMERS,
  NODE_BUILD_SCRIPT_BOUNDARIES,
  AUTHORING_ENTRY,
  MAIN_ENTRY,
  MAIN_SKIPPED_EDGES,
  SERVING_ENTRY,
} from "./lint-production-import-closure.mjs";

/**
 * The repository's own rows, handed to a synthetic tree on purpose.
 *
 * These tests probe the rows themselves — whether the key still discriminates,
 * and whether an unmatched row fails as stale — so they must be measured
 * against trees this file controls, with the real rows in force. That is why
 * they pass the lists explicitly: linting a foreign root applies no waivers by
 * default, precisely so an unrelated caller pointing `--root` at some other
 * tree does not inherit rows written for files that tree never had.
 */
const REPOSITORY_ROWS = {
  evalEdges: ALLOWED_PRODUCTION_EVAL_EDGES,
  unresolvableSites: ALLOWED_UNRESOLVABLE_IMPORT_SITES,
};
const BROKER_ROWS = {
  ...REPOSITORY_ROWS,
  unresolvableSites: ALLOWED_UNRESOLVABLE_IMPORT_SITES.filter(
    (site) => site.importer === "packages/browser-shell/src/module-broker.ts",
  ),
};
const SHELL_ROWS = {
  ...REPOSITORY_ROWS,
  unresolvableSites: ALLOWED_UNRESOLVABLE_IMPORT_SITES.filter(
    (site) => site.importer === "packages/browser-shell/src/project-shell-module-loader.ts",
  ),
};

/** Build a throwaway repo root holding one production module, and hand it to `lint`. */
function withSyntheticRoot(files, lint, links = {}) {
  const root = mkdtempSync(join(tmpdir(), "import-closure-test-"));
  try {
    for (const [relative, source] of Object.entries(files)) {
      const path = join(root, relative);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, source, "utf8");
    }
    for (const [from, to] of Object.entries(links)) {
      const linkPath = join(root, from);
      mkdirSync(dirname(linkPath), { recursive: true });
      symlinkSync(join(root, to), linkPath);
    }
    return lint(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Lint a throwaway root with the repository's rows deliberately in force. */
function lintSyntheticRepo(files, rows = BROKER_ROWS) {
  return withSyntheticRoot(files, (root) => checkProductionImportClosure(root, rows));
}

/**
 * Lint a throwaway root the way an ordinary `--root` caller does: no explicit
 * rows, so the production default decides which rows apply to a foreign tree.
 */
function lintForeignRoot(files, links) {
  return withSyntheticRoot(files, (root) => checkProductionImportClosure(root), links);
}

const hasFailure = (result, needle) => result.failures.some((failure) => failure.includes(needle));

// ── A non-literal import is red by default ───────────────────────────────────

const unwaived = lintSyntheticRepo({
  "packages/other/src/index.ts":
    "export async function load(name: string) {\n" + "  return await import(name);\n" + "}\n",
});
assert.ok(
  hasFailure(unwaived, "uses a non-literal dynamic import"),
  "an unwaived non-literal dynamic import must fail the closure",
);

const unwaivedRequire = lintSyntheticRepo({
  "packages/other/src/index.ts":
    "export function load(name: string) {\n  return require(name);\n}\n",
});
assert.ok(
  hasFailure(unwaivedRequire, "uses a non-literal require"),
  "an unwaived non-literal require must fail the closure",
);

// A template literal with a substitution could have been written as a literal,
// and is exactly the shape a waiver must never quietly absorb.
const templateSpecifier = lintSyntheticRepo({
  "packages/other/src/index.ts":
    "export async function load(name: string) {\n" +
    "  return await import(`./handlers/${name}.js`);\n" +
    "}\n",
});
assert.ok(
  hasFailure(templateSpecifier, "uses a non-literal dynamic import"),
  "an interpolated template specifier must fail the closure",
);

// ── The waiver discriminates on each part of its key ─────────────────────────

const WAIVED_IMPORTER = "packages/browser-shell/src/module-broker.ts";
const MODULE_BROKER_SRC =
  "export function createProductionModuleBroker(url: string): Promise<unknown> {\n" +
  "  return import(url);\n" +
  "}\n";

// (a) Exact match at the allow-listed importer/expression: admitted.
const exact = lintSyntheticRepo({
  [WAIVED_IMPORTER]: MODULE_BROKER_SRC,
});
assert.deepEqual(
  exact.failures,
  [],
  `the allow-listed site must be admitted; got:\n${exact.failures.join("\n")}`,
);
assert.equal(exact.waivedUnresolvableSites.length, 1);

// (b) Same file, DIFFERENT expression: still red. This is the anti-blanket
//     proof — the waiver is not "module-broker.ts may import anything dynamically".
const otherExpression = lintSyntheticRepo({
  [WAIVED_IMPORTER]:
    "export async function load(url: string) {\n" +
    "  return await import(otherUrl(url));\n" +
    "}\n",
});
assert.ok(
  hasFailure(otherExpression, "uses a non-literal dynamic import"),
  "a different non-literal expression in the waived file must still fail",
);

// (c) Same file, same expression text, different KIND: still red.
const otherKind = lintSyntheticRepo({
  [WAIVED_IMPORTER]: "export function load(url: string) {\n" + "  return require(url);\n" + "}\n",
});
assert.ok(
  hasFailure(otherKind, "uses a non-literal require"),
  "the same expression under a different import kind must still fail",
);

// (d) Same expression, DIFFERENT file: still red. A waiver is a site, not a
//     spelling that travels.
const otherImporter = lintSyntheticRepo({
  "packages/elsewhere/src/index.ts":
    "export async function load(url: string) {\n" + "  return await import(url);\n" + "}\n",
});
assert.ok(
  hasFailure(otherImporter, "uses a non-literal dynamic import"),
  "the waived expression in another file must still fail",
);

// (e) Whitespace and line position are not part of the key: reformatting the
//     call must not silently drop the waiver into a red.
const reformatted = lintSyntheticRepo({
  [WAIVED_IMPORTER]:
    "// a comment that moves the call down a line\n" +
    "export async function load(url: string) {\n" +
    "  return await import(\n" +
    "    url,\n" +
    "  );\n" +
    "}\n",
});
assert.deepEqual(
  reformatted.failures,
  [],
  `reformatting the waived call must not change its verdict; got:\n${reformatted.failures.join("\n")}`,
);
assert.ok(
  reformatted.waivedUnresolvableSites[0].line > 1,
  "the reported line must track the source, not the allow-list row",
);

// ── A waiver that stops describing the tree is red ───────────────────────────

const stale = lintSyntheticRepo(
  {
    "packages/other/src/index.ts": "export const value = 1;\n",
  },
  REPOSITORY_ROWS,
);
assert.ok(
  hasFailure(stale, "stale unresolvable-import exception"),
  "an allow-list row with no matching site in the tree must fail",
);

const shellLoader = "packages/browser-shell/src/project-shell-module-loader.ts";
const shellAssetImport = "export async function load(path: string) { return import(path); }\n";
const shellExact = lintSyntheticRepo(
  {
    [shellLoader]:
      shellAssetImport +
      "export function loadPanel(importModule = (url: string) => import(url)) {}\n",
  },
  SHELL_ROWS,
);
assert.deepEqual(
  shellExact.failures,
  [],
  "the shell asset and release partition imports must be admitted",
);
assert.equal(shellExact.waivedUnresolvableSites.length, 2);
const shellOtherExpression = lintSyntheticRepo(
  {
    [shellLoader]:
      shellAssetImport +
      "export function loadPanel(importModule = (url: string) => import(other(url))) {}\n",
  },
  SHELL_ROWS,
);
assert.ok(hasFailure(shellOtherExpression, "uses a non-literal dynamic import"));

// ── …but only against the tree the rows describe ─────────────────────────────
// The staleness sweep is bidirectional over rows keyed to repository-relative
// paths, so running the closure over a foreign root — which `--root` exists to
// do — once reported the entire list as stale, because no row can match a tree
// that never contained the file. That made every `--root` run red regardless of
// what the analyzed tree actually did.

const foreignRoot = lintForeignRoot({
  "packages/other/src/index.ts": "export const value = 1;\n",
});
assert.deepEqual(
  foreignRoot.failures,
  [],
  "a clean foreign root must not inherit this repository's rows as stale rows; " +
    `got:\n${foreignRoot.failures.join("\n")}`,
);
assert.deepEqual(
  foreignRoot.unresolvableAllowlist,
  [],
  "a foreign root must report no unresolvable-import waivers in force",
);

const relativeCssAsset = lintForeignRoot({
  "packages/app/src/index.tsx": 'import "./App.css";\nexport const value = 1;\n',
  "packages/app/src/App.css": "main { display: block; }\n",
});
assert.deepEqual(
  relativeCssAsset.failures,
  [],
  `an existing relative CSS asset must terminate the inspected closure; got:\n${relativeCssAsset.failures.join("\n")}`,
);

const missingCssAsset = lintForeignRoot({
  "packages/app/src/index.tsx": 'import "./missing.css";\nexport const value = 1;\n',
});
assert.ok(
  hasFailure(missingCssAsset, 'imports unresolved repository-local specifier "./missing.css"'),
  "a missing relative CSS asset must fail the closure",
);

// The other direction, and the reason the default is empty rather than merely
// stale-exempt: a foreign root must not silently inherit a waiver either. The
// same file and expression the real tree waives is red under a foreign root.
const foreignWaivedShape = lintForeignRoot({
  [WAIVED_IMPORTER]: MODULE_BROKER_SRC,
});
assert.ok(
  hasFailure(foreignWaivedShape, "uses a non-literal dynamic import"),
  "a foreign root must not inherit the repository's waiver for the same site",
);

// ── Fork closure boundary (`packages/solid-kernel`) ───────────────────────────
// A resolved edge into the fork is a boundary only when the specifier is
// `solid-js` / `solid-js/*` / `@solidjs/*`. Other specifiers that resolve into
// the fork (`@karst/solid-kernel`, a relative path) fail. The fork is not
// queued either way; internals stay owned by solid-kernel-vendor check.

const FORK_PACKAGE_JSON =
  JSON.stringify(
    {
      name: "@karst/solid-kernel",
      type: "module",
      exports: { ".": "./solid/src/index.ts" },
    },
    null,
    2,
  ) + "\n";
const FORK_INDEX = "export function createSignal() { return 1; }\n";

const forkViaSolidJs = lintForeignRoot(
  {
    "packages/catalog/src/index.ts":
      'import { createSignal } from "solid-js";\nexport { createSignal };\n',
    "packages/solid-kernel/package.json": FORK_PACKAGE_JSON,
    "packages/solid-kernel/solid/src/index.ts": FORK_INDEX,
  },
  { "packages/catalog/node_modules/solid-js": "packages/solid-kernel" },
);
assert.deepEqual(
  forkViaSolidJs.failures,
  [],
  `importing the fork as "solid-js" must be a green boundary; got:\n${forkViaSolidJs.failures.join("\n")}`,
);
assert.equal(
  forkViaSolidJs.forkBoundaryEdges,
  1,
  "the catalog→solid-js edge must be counted as a fork-boundary edge",
);

const forkViaWorkspaceName = lintForeignRoot(
  {
    "packages/catalog/src/index.ts":
      'import { createSignal } from "@karst/solid-kernel";\nexport { createSignal };\n',
    "packages/solid-kernel/package.json": FORK_PACKAGE_JSON,
    "packages/solid-kernel/solid/src/index.ts": FORK_INDEX,
  },
  { "packages/catalog/node_modules/@karst/solid-kernel": "packages/solid-kernel" },
);
assert.ok(
  hasFailure(
    forkViaWorkspaceName,
    'imports the Solid fork by a non-ecosystem specifier "@karst/solid-kernel"; use solid-js / @solidjs/* (ecosystem names only)',
  ),
  `@karst/solid-kernel by name must fail; got:\n${forkViaWorkspaceName.failures.join("\n")}`,
);

const forkViaRelative = lintForeignRoot({
  "packages/catalog/src/index.ts":
    'import { x } from "../../solid-kernel/signals/src/core/instrument.ts";\nexport { x };\n',
  "packages/solid-kernel/signals/src/core/instrument.ts": "export const x = 1;\n",
});
assert.ok(
  hasFailure(
    forkViaRelative,
    'imports the Solid fork by a non-ecosystem specifier "../../solid-kernel/signals/src/core/instrument.ts"; use solid-js / @solidjs/* (ecosystem names only)',
  ),
  `a relative path into the fork must fail; got:\n${forkViaRelative.failures.join("\n")}`,
);

const notForked = lintForeignRoot({
  "packages/catalog/src/index.ts":
    'import { x } from "../../nf-transform/src/index.ts";\nexport { x };\n',
  "packages/nf-transform/src/index.ts": "export const x = 1;\n",
});
assert.equal(
  notForked.forkBoundaryEdges,
  0,
  "a resolved edge that is not inside packages/solid-kernel is not a fork-boundary edge",
);

// ── Core-bridge final-owner directions ──────────────────────────────────────

const closedOwnerSourceEdges = withSyntheticRoot(
  {
    "packages/atlas/package.json": '{"name":"@karst/atlas"}\n',
    "packages/atlas/src/index.ts":
      'import { catalog } from "../../catalog/src/index.ts";\nexport { catalog };\n',
    "packages/catalog/package.json": '{"name":"@karst/catalog"}\n',
    "packages/catalog/src/index.ts": "export const catalog = 1;\n",
  },
  (root) =>
    checkProductionImportClosure(root, {
      evalEdges: [],
      unresolvableSites: [],
      packageMode: "post-move",
    }),
);
assert.ok(
  hasFailure(closedOwnerSourceEdges, "forbidden package direction @karst/atlas -> @karst/catalog"),
  "the atlas owner must reject non-neutral workspace packages omitted by a deny-list",
);

const closedOwnerManifestEdges = withSyntheticRoot(
  {
    "packages/atlas/package.json":
      '{"name":"@karst/atlas","dependencies":{"@karst/queries":"workspace:*"}}\n',
    "packages/atlas/src/index.ts": "export const program = 1;\n",
    "packages/queries/package.json": '{"name":"@karst/queries"}\n',
    "packages/queries/src/index.ts": "export const queries = 1;\n",
  },
  (root) =>
    checkProductionImportClosure(root, {
      evalEdges: [],
      unresolvableSites: [],
      packageMode: "post-move",
    }),
);
assert.ok(
  hasFailure(
    closedOwnerManifestEdges,
    "forbidden package dependency @karst/atlas -> @karst/queries",
  ),
  "the atlas owner must reject a forbidden manifest-only workspace dependency",
);

const evaluationFixtureLeak = lintForeignRoot({
  "packages/example/src/index.ts":
    'import { fixture } from "../test/fixtures/example.ts";\nexport { fixture };\n',
  "packages/example/test/fixtures/example.ts": "export const fixture = 1;\n",
});
assert.ok(
  hasFailure(
    evaluationFixtureLeak,
    "imports evaluation-owned packages/example/test/fixtures/example.ts",
  ),
  "the bridge boundary extension must preserve production-to-evaluation confinement",
);

// A story beside its component is evaluation material: its Storybook-only
// imports do not make it a production root, but production code importing a
// story still leaks evaluation code into the closure.
const storyBesideComponent = lintForeignRoot({
  "packages/example/src/button.tsx": "export const Button = 1;\n",
  "packages/example/src/button.stories.tsx":
    'import type { Meta } from "storybook-solidjs-vite";\n' +
    'import { Button } from "./button.tsx";\n' +
    "export default { component: Button } as Meta;\n",
});
assert.deepEqual(
  storyBesideComponent.failures,
  [],
  "a story's Storybook-only imports must not make it a production root",
);
const storyLeak = lintForeignRoot({
  "packages/example/src/index.ts": 'import story from "./button.stories.tsx";\nexport { story };\n',
  "packages/example/src/button.stories.tsx": "export default {};\n",
});
assert.ok(
  hasFailure(storyLeak, "imports evaluation-owned packages/example/src/button.stories.tsx"),
  "production code importing a story must fail the closure",
);

// ── Authoring-only subtrees ──────────────────────────────────────────────────

const TEMPLATE_ROWS = {
  evalEdges: [],
  unresolvableSites: [],
  authoringOnly: AUTHORING_ONLY_SOURCE_SUBTREES,
};
const TEMPLATE_SOURCE =
  'import { hole } from "karst/templates";\nexport function T() { return hole<string>("x"); }\n';
const templatesExcluded = withSyntheticRoot(
  {
    "packages/catalog/package.json": '{"name":"@karst/catalog"}\n',
    "packages/karst/package.json": '{"name":"karst"}\n',
    "packages/catalog/src/templates/list.tsx": TEMPLATE_SOURCE,
    "packages/catalog/src/templates/tables.gen.ts":
      'import { hole } from "karst/templates";\nexport { hole };\n',
  },
  (root) => checkProductionImportClosure(root, TEMPLATE_ROWS),
);
assert.deepEqual(
  templatesExcluded.authoringOnlyModules.map((entry) => entry.file),
  ["packages/catalog/src/templates/list.tsx"],
  "only the row's extension under its directory is excluded",
);
assert.ok(
  hasFailure(
    templatesExcluded,
    'tables.gen.ts:1 imports unresolved workspace specifier "karst/templates"',
  ),
  "a .ts module beside the templates stays a production root",
);
assert.ok(
  !hasFailure(templatesExcluded, "list.tsx"),
  "an excluded template is not a production root",
);

const templateImported = withSyntheticRoot(
  {
    "packages/catalog/package.json": '{"name":"@karst/catalog"}\n',
    "packages/karst/package.json": '{"name":"karst"}\n',
    "packages/catalog/src/templates/list.tsx": TEMPLATE_SOURCE,
    "packages/catalog/src/index.ts": 'export { T } from "./templates/list.tsx";\n',
  },
  (root) => checkProductionImportClosure(root, TEMPLATE_ROWS),
);
assert.ok(
  hasFailure(
    templateImported,
    'list.tsx:1 imports unresolved workspace specifier "karst/templates"',
  ),
  "production code importing an excluded template walks it and fails",
);

const staleTemplates = withSyntheticRoot(
  { "packages/catalog/src/index.ts": "export const x = 1;\n" },
  (root) => checkProductionImportClosure(root, TEMPLATE_ROWS),
);
assert.ok(
  hasFailure(staleTemplates, "stale authoring-only exclusion: packages/catalog/src/templates"),
  "an exclusion row that excludes nothing is stale",
);

// the nested Node worker's custom build imports remain confined to their actual owning source paths.
const NODE_WORKER = "packages/browser-runtime/src/node";
const NODE_PINS = "packages/browser-runtime/node-pins.json";
const NODE_WORKER_ROWS = { evalEdges: [], unresolvableSites: [], nodeWorkerBuild: true };
const NODE_SOURCE_PIN = {
  repository: "https://github.com/nodejs/node.git",
  version: "v25.9.0",
  commit: "a".repeat(40),
  archiveUrl: "https://nodejs.org/dist/v25.9.0/node-v25.9.0.tar.gz",
  archiveSha256: "b".repeat(64),
};
const NODE_WORKER_FILES = {
  "packages/browser-runtime/package.json": '{"name":"@karst/browser-runtime"}\n',
  [NODE_PINS]: JSON.stringify({ nodeCore: NODE_SOURCE_PIN }),
};
const lintNodeWorker = (files, links = {}) =>
  withSyntheticRoot(
    { ...NODE_WORKER_FILES, ...files },
    (root) => checkProductionImportClosure(root, NODE_WORKER_ROWS),
    links,
  );
const localNodeOverride = lintNodeWorker({
  [`${NODE_WORKER}/guest/builtins/buffer.ts`]: 'export { value } from "node-core:buffer";\n',
  [`${NODE_WORKER}/guest/node-core/lib/buffer.js`]: "export const value = 1;\n",
});
assert.deepEqual(localNodeOverride.failures, []);
assert.equal(
  localNodeOverride.buildInputEdges,
  0,
  "a local override is inspected, not an external boundary",
);

const pinnedNodeArchive = lintNodeWorker({
  [`${NODE_WORKER}/guest/builtins/path.ts`]: 'export { default } from "node-core:path";\n',
  [`${NODE_WORKER}/guest/node-core/lib/http.js`]: 'import "internal/timers";\n',
});
assert.deepEqual(pinnedNodeArchive.failures, []);
assert.equal(pinnedNodeArchive.buildInputEdges, 2);
assert.deepEqual(pinnedNodeArchive.externalBuildInputs, [NODE_SOURCE_PIN]);
const explicitInternalInputs = lintNodeWorker({
  [`${NODE_WORKER}/guest/index.ts`]:
    'import "internal/fs/example";\nimport "internal/deps/example";\n',
  [`${NODE_WORKER}/guest/node-core/lib/internal/fs/example.js`]: "export const value = 1;\n",
  [`${NODE_WORKER}/guest/node-core/lib/internal/deps/example.js`]: "export const ignored = 1;\n",
});
assert.deepEqual(explicitInternalInputs.failures, []);
assert.equal(
  explicitInternalInputs.buildInputEdges,
  1,
  "explicit internal/fs selects a local override while internal/deps always names the external Node deps input",
);

const missingNodePin = lintNodeWorker({
  [NODE_PINS]: "{}\n",
  [`${NODE_WORKER}/guest/builtins/path.ts`]: 'import "node-core:path";\n',
});
assert.ok(hasFailure(missingNodePin, "Node source input has no valid node-pins.json identity"));
const invalidNodePin = lintNodeWorker({
  [NODE_PINS]: JSON.stringify({
    nodeCore: { ...NODE_SOURCE_PIN, archiveSha256: "unpinned" },
  }),
  [`${NODE_WORKER}/guest/builtins/path.ts`]: 'import "node-core:path";\n',
});
assert.ok(hasFailure(invalidNodePin, "Node source input has no valid node-pins.json identity"));

const wrongNodeImporters = lintNodeWorker({
  [`${NODE_WORKER}/host/index.ts`]: 'import "node-core:path";\n',
  "packages/other/src/index.ts": 'import "node-core:path";\n',
  [`${NODE_WORKER}/guest/other.ts`]: 'import "internal/timers";\nimport "unrelated:path";\n',
});
assert.equal(
  wrongNodeImporters.failures.length,
  4,
  "neither another package nor audited worker source gains bare internal aliases",
);
const traversingNodeRequests = lintNodeWorker({
  [`${NODE_WORKER}/guest/index.ts`]:
    'import "node-core:../escape";\nimport "node-core:/absolute";\n',
});
assert.equal(traversingNodeRequests.failures.length, 2);
assert.ok(
  traversingNodeRequests.failures.every((failure) =>
    failure.includes("invalid node-worker Node source request"),
  ),
);

const overrideEvaluationLeak = lintNodeWorker(
  {
    [`${NODE_WORKER}/guest/index.ts`]: 'import "node-core:fixture";\n',
    "tools/fixtures/node-input.js": "export const fixture = 1;\n",
  },
  { [`${NODE_WORKER}/guest/node-core/lib/fixture.js`]: "tools/fixtures/node-input.js" },
);
assert.ok(
  hasFailure(overrideEvaluationLeak, "imports evaluation-owned tools/fixtures/node-input.js"),
  "a custom alias cannot hide a local production-to-evaluation edge",
);
const nodeWorkerTestLeak = lintNodeWorker({
  [`${NODE_WORKER}/guest/index.ts`]: 'import "../../../test/fixture.ts";\n',
  ["packages/browser-runtime/test/fixture.ts"]: "export const fixture = 1;\n",
});
assert.ok(
  hasFailure(
    nodeWorkerTestLeak,
    "imports evaluation-owned packages/browser-runtime/test/fixture.ts",
  ),
  "browser-runtime tests stay evaluation-owned for browser-node source",
);

for (const importer of [`${NODE_WORKER}/host/network.ts`, `${NODE_WORKER}/guest/index.ts`]) {
  const sites = ALLOWED_UNRESOLVABLE_IMPORT_SITES.filter((site) => site.importer === importer);
  for (const site of sites) {
    const call = site.unresolvedKind === "require" ? "require" : "import";
    const rows = { evalEdges: [], unresolvableSites: [site] };
    assert.deepEqual(
      lintSyntheticRepo({ [importer]: `${call}(${site.expression});\n` }, rows).failures,
      [],
    );
    const changedSite = lintSyntheticRepo({ [importer]: `${call}(otherTarget);\n` }, rows);
    assert.ok(hasFailure(changedSite, "uses a non-literal"));
    assert.ok(hasFailure(changedSite, "stale unresolvable-import exception"));
  }
}
const workerImporter = `${NODE_WORKER}/guest/index.ts`;
const workerRows = {
  evalEdges: [],
  unresolvableSites: ALLOWED_UNRESOLVABLE_IMPORT_SITES.filter(
    (site) => site.importer === workerImporter,
  ),
};
const workerLoads = "require(run.initializer.target);\n";
assert.deepEqual(
  lintSyntheticRepo({ [workerImporter]: workerLoads }, workerRows).failures,
  [],
  "the runtime initializer is a host-loaded site",
);
assert.ok(
  hasFailure(
    lintSyntheticRepo(
      {
        [workerImporter]: workerLoads + "require(m.target);\n",
      },
      workerRows,
    ),
    "uses a non-literal require",
  ),
  "the retired target expression is no longer waived",
);
const foreignBuildShape = lintForeignRoot({
  ...NODE_WORKER_FILES,
  [`${NODE_WORKER}/guest/index.ts`]: 'import "node-core:path";\n',
});
assert.ok(
  hasFailure(foreignBuildShape, 'undeclared external specifier "node-core:path"'),
  "an unrelated --root tree does not inherit this repository's build-input model",
);

// A Workers runtime module is a builtin of that runtime, not an undeclared package; only the
// named ones are.
const workersModule = (specifier) =>
  lintSyntheticRepo(
    { "packages/a/src/x.ts": `export const load = () => import(${JSON.stringify(specifier)});\n` },
    { evalEdges: [], unresolvableSites: [] },
  );
assert.deepEqual(workersModule("cloudflare:workers").failures, []);
assert.ok(
  hasFailure(workersModule("cloudflare:email"), 'undeclared external specifier "cloudflare:email"'),
  "a Workers runtime module not named in WORKERS_RUNTIME_MODULES stays red",
);

const siblingFiles = {
  "packages/a/src/x.ts": 'import { y } from "../../b/src/y.ts";\nexport const x = y;\n',
  "packages/b/src/y.ts": "export const y = 1;\n",
};
const noCrossRows = { evalEdges: [], unresolvableSites: [] };
assert.ok(
  hasFailure(
    lintSyntheticRepo(siblingFiles, noCrossRows),
    "reaches packages/b/src/y.ts by relative path",
  ),
  "a relative specifier into a sibling package bypasses its exports map",
);
assert.deepEqual(
  lintSyntheticRepo(
    {
      "packages/a/src/x.ts": 'import { z } from "./z.ts";\nexport const x = z;\n',
      "packages/a/src/z.ts": "export const z = 1;\n",
    },
    noCrossRows,
  ).failures,
  [],
  "a relative specifier inside one package is ordinary",
);
const siblingRow = { importer: "packages/a/src/x.ts", target: "packages/b", reason: "test" };
assert.deepEqual(
  lintSyntheticRepo(siblingFiles, { ...noCrossRows, crossPackageRelative: [siblingRow] }).failures,
  [],
);
assert.ok(
  hasFailure(
    lintSyntheticRepo(siblingFiles, {
      ...noCrossRows,
      crossPackageRelative: [{ ...siblingRow, target: "packages/c" }],
    }),
    "by relative path",
  ),
  "a row admits only its named target package",
);
assert.ok(
  hasFailure(
    lintSyntheticRepo(
      { "packages/b/src/y.ts": "export const y = 1;\n" },
      {
        ...noCrossRows,
        crossPackageRelative: [siblingRow],
      },
    ),
    "stale cross-package relative exception",
  ),
  "an unexercised row fails as stale",
);
assert.ok(ALLOWED_CROSS_PACKAGE_RELATIVE_EDGES.every((row) => row.reason.length > 0));

const internalRow = {
  specifier: "@karst/b/internal/mint",
  importers: ["packages/a"],
  reason: "test",
};
const internalImporter = (pkg) => ({
  [`packages/${pkg}/src/x.ts`]:
    'import { mint } from "@karst/b/internal/mint";\nexport { mint };\n',
});
const internalRows = { ...noCrossRows, internalExports: [internalRow] };
assert.ok(
  !hasFailure(lintSyntheticRepo(internalImporter("a"), internalRows), "internal export"),
  "the named owner may import an internal export",
);
assert.ok(
  hasFailure(lintSyntheticRepo(internalImporter("c"), internalRows), "only packages/a may import"),
  "any other package may not",
);
assert.ok(
  hasFailure(
    lintSyntheticRepo(internalImporter("a"), noCrossRows),
    "no INTERNAL_EXPORT_CONSUMERS row names",
  ),
  "an internal export with no row fails",
);
assert.ok(
  hasFailure(
    lintSyntheticRepo({ "packages/a/src/x.ts": "export const x = 1;\n" }, internalRows),
    "stale internal-export row",
  ),
  "an unimported row fails as stale",
);
assert.ok(
  INTERNAL_EXPORT_CONSUMERS.every((row) => row.importers.length > 0 && row.reason.length > 0),
);

// ── Serving's closure: edges into @karst/authoring only by row ────────────────
const SERVING_READER = "packages/project-service/src/reader.ts";
const AUTHORING_WIRE = "packages/authoring/src/wire.ts";
const servingFiles = (readerSource) => ({
  "packages/project-service/package.json":
    '{"name":"@karst/project-service","dependencies":{"@karst/authoring":"workspace:*"}}\n',
  [SERVING_ENTRY]: 'import { a } from "./reader.ts";\nexport const s = a;\n',
  [SERVING_READER]: readerSource,
  "packages/authoring/package.json":
    '{"name":"@karst/authoring","exports":{"./wire":"./src/wire.ts"}}\n',
  [AUTHORING_WIRE]: "export const wire = 1;\n",
});
const VALUE_READER = 'import { wire } from "@karst/authoring/wire";\nexport const a = wire;\n';
const TYPE_READER =
  'import type { wire } from "@karst/authoring/wire";\nexport const a: typeof wire = 1;\n';
const servingRow = { importer: SERVING_READER, target: AUTHORING_WIRE, reason: "test" };
const lintServing = (readerSource, servingAuthoringEdges) =>
  withSyntheticRoot(
    servingFiles(readerSource),
    (root) =>
      checkProductionImportClosure(root, {
        ...noCrossRows,
        servingEntry: SERVING_ENTRY,
        servingAuthoringEdges,
      }),
    { "packages/project-service/node_modules/@karst/authoring": "packages/authoring" },
  );
const newServingEdge = lintServing(VALUE_READER, []);
assert.ok(
  hasFailure(
    newServingEdge,
    `serving closure: ${SERVING_ENTRY} -> ${SERVING_READER}:1 imports ${AUTHORING_WIRE}`,
  ),
  `a new edge into @karst/authoring fails with its chain; got:\n${newServingEdge.failures.join("\n")}`,
);
const rowedServingEdge = lintServing(VALUE_READER, [servingRow]);
assert.deepEqual(rowedServingEdge.failures, [], "a row admits its exact edge");
assert.equal(rowedServingEdge.servingModules, 3);
assert.equal(rowedServingEdge.servingAuthoringModules, 1);
assert.deepEqual(
  lintServing(TYPE_READER, []).failures,
  [],
  "a type-only edge loads nothing and needs no row",
);
assert.ok(
  hasFailure(
    lintServing(TYPE_READER, [servingRow]),
    `stale serving-authoring edge: serving's closure has no edge ${SERVING_READER} -> ${AUTHORING_WIRE}`,
  ),
  "a row no edge uses fails as stale",
);
assert.ok(
  ALLOWED_SERVING_AUTHORING_EDGES.every(
    (row) =>
      !row.importer.startsWith("packages/authoring/") &&
      row.target.startsWith("packages/authoring/src/"),
  ),
  "serving-authoring rows name an importer outside @karst/authoring and a module inside it",
);

// ── Authoring's closure: no pi-service.ts outside serving's composition ──────
const PS_DIR = "packages/project-service/src/";
const lintAuthoring = (helperSource) =>
  withSyntheticRoot(
    {
      "packages/project-service/package.json": '{"name":"@karst/project-service"}\n',
      [AUTHORING_ENTRY]:
        'const s = import("./same-thread-boundary.ts");\nimport { h } from "./helper.ts";\n' +
        "export const r = [s, h];\n",
      [`${PS_DIR}same-thread-boundary.ts`]:
        'import { c } from "./compose-serving.ts";\nexport const s = c;\n',
      [`${PS_DIR}compose-serving.ts`]:
        'import { pi } from "./pi-service.ts";\nexport const c = pi;\n',
      [`${PS_DIR}pi-service.ts`]: "export const pi = 1;\n",
      [`${PS_DIR}helper.ts`]: helperSource,
    },
    (root) =>
      checkProductionImportClosure(root, { ...noCrossRows, authoringEntry: AUTHORING_ENTRY }),
  );
assert.deepEqual(
  lintAuthoring("export const h = 1;\n").failures,
  [],
  "serving's composition may load pi-service.ts; authoring's walk does not enter it",
);
assert.deepEqual(
  lintAuthoring('import type { pi } from "./pi-service.ts";\nexport const h: typeof pi = 1;\n')
    .failures,
  [],
  "a type-only edge loads nothing",
);
const authoringPi = lintAuthoring('import { pi } from "./pi-service.ts";\nexport const h = pi;\n');
assert.ok(
  hasFailure(
    authoringPi,
    `authoring closure: ${AUTHORING_ENTRY} -> ${PS_DIR}helper.ts -> ${PS_DIR}pi-service.ts`,
  ),
  `authoring reaching pi-service.ts fails with its chain; got:\n${authoringPi.failures.join("\n")}`,
);

// ── Main thread's closure: no TypeScript, and a compile-stack ratchet ──
// commands -> (dynamic) node-project-service -> serving-thread -> nf-transform's n.ts -> TypeScript;
// the dispatcher's edge to native-project-service.ts is skipped, not the file.
const CLI_DIR = "packages/cli/src/project/";
const NATIVE = "packages/project-service/src/native-project-service.ts";
const nativeSkip = {
  importer: `${CLI_DIR}node-project-service.ts`,
  target: NATIVE,
  reason: "test",
};
const lintMain = (servingThreadSource, mainThreadRatchet, mainSkippedEdges = [nativeSkip]) =>
  withSyntheticRoot(
    {
      "packages/cli/package.json":
        '{"name":"@karst/cli","dependencies":{"@karst/nf-transform":"workspace:*"}}\n',
      [MAIN_ENTRY]: 'export const start = () => import("./node-project-service.ts");\n',
      [`${CLI_DIR}node-project-service.ts`]:
        'export const a = () => import("./serving-thread.ts");\n' +
        'export const b = () => import("../../../project-service/src/native-project-service.ts");\n',
      [`${CLI_DIR}serving-thread.ts`]: servingThreadSource,
      "packages/project-service/package.json":
        '{"name":"@karst/project-service","dependencies":{"@karst/nf-transform":"workspace:*"}}\n',
      "packages/project-service/src/native-project-service.ts":
        'import { n } from "@karst/nf-transform/m";\nexport const x = n;\n',
      "packages/nf-transform/package.json":
        '{"name":"@karst/nf-transform","dependencies":{"@typescript/typescript6":"6.0.1"},' +
        '"exports":{"./m":"./src/m.ts","./n":"./src/n.ts","./t":"./src/t.ts"}}\n',
      "packages/nf-transform/src/n.ts":
        'import ts from "@typescript/typescript6";\nexport const n = ts;\n',
      "packages/nf-transform/src/m.ts": "export const n = 1;\n",
      "packages/nf-transform/src/t.ts":
        'import type ts from "@typescript/typescript6";\nexport const t: typeof ts | 1 = 1;\n',
    },
    (root) =>
      checkProductionImportClosure(root, {
        ...noCrossRows,
        crossPackageRelative: [
          {
            importer: CLI_DIR,
            target: "packages/project-service",
            reason: "test",
          },
        ],
        mainEntry: MAIN_ENTRY,
        mainThreadRatchet,
        mainSkippedEdges,
      }),
    {
      "packages/cli/node_modules/@karst/nf-transform": "packages/nf-transform",
      "packages/project-service/node_modules/@karst/nf-transform": "packages/nf-transform",
    },
  );
const TS_SERVING = 'import { n } from "@karst/nf-transform/n";\nexport const s = n;\n';
const M_SERVING = 'import { n } from "@karst/nf-transform/m";\nexport const s = n;\n';
const exactMain = lintMain(M_SERVING, { compileStackModules: 1 });
assert.deepEqual(
  exactMain.failures,
  [],
  `a TypeScript-free closure at its ceiling passes; got:\n${exactMain.failures.join("\n")}`,
);
assert.equal(exactMain.mainThread.modules, 4, "native-project-service.ts is not walked");
assert.deepEqual(
  lintMain(TS_SERVING, { compileStackModules: 1 }).failures,
  [
    `main-thread closure: ${MAIN_ENTRY} -> ${CLI_DIR}node-project-service.ts -> ` +
      `${CLI_DIR}serving-thread.ts -> packages/nf-transform/src/n.ts imports TypeScript; ` +
      "worker mode's main thread loads none",
  ],
  "a closure module that imports TypeScript fails with its chain",
);
assert.ok(
  hasFailure(
    lintMain(M_SERVING, { compileStackModules: 0 }),
    `main-thread closure: 1 compileStackModules from ${MAIN_ENTRY}, over the ratchet's 0`,
  ),
  "a count over its ceiling fails",
);
assert.ok(
  hasFailure(
    lintMain(M_SERVING, { compileStackModules: 2 }),
    "stale main-thread ratchet: 1 compileStackModules",
  ),
  "a count under its ceiling fails until the ceiling is lowered",
);
const typeOnlyMain = lintMain('import { t } from "@karst/nf-transform/t";\nexport const s = t;\n', {
  compileStackModules: 1,
});
assert.deepEqual(
  typeOnlyMain.failures,
  [],
  `a type-only TypeScript import reaches nothing; got:\n${typeOnlyMain.failures.join("\n")}`,
);

const secondNativeImporter = lintMain(
  'import { x } from "../../../project-service/src/native-project-service.ts";\nexport const s = x;\n',
  { compileStackModules: 1 },
);
assert.deepEqual(
  secondNativeImporter.failures,
  [],
  `a second importer of a skipped edge's target is walked; got:\n${secondNativeImporter.failures.join("\n")}`,
);
assert.equal(secondNativeImporter.mainThread.modules, 5, "serving-thread's own edge reaches it");
assert.ok(
  hasFailure(
    lintMain(M_SERVING, { compileStackModules: 1 }, [
      nativeSkip,
      { importer: `${CLI_DIR}serving-thread.ts`, target: NATIVE, reason: "test" },
    ]),
    `stale main-thread skipped edge: the main thread's closure has no edge ${CLI_DIR}serving-thread.ts -> ${NATIVE}`,
  ),
  "a skipped-edge row no edge uses fails as stale",
);
assert.ok(
  MAIN_SKIPPED_EDGES.every((row) => row.importer && row.target && row.reason),
  "each skipped edge names its importer, target and reason",
);

// ── Crypto modules only inside packages/crypto/src ───────────────────────────
// Unresolved externals must be declared to stay green, so each package declares what it imports.

const CRYPTO_DEPENDENCIES = '"dependencies":{"hash-wasm":"4.12.0","@noble/hashes":"2.0.1"}';
const manifest = (name) => `{"name":"${name}",${CRYPTO_DEPENDENCIES}}\n`;
const cryptoRows = (importers = []) => ({
  evalEdges: [],
  unresolvableSites: [],
  cryptoImporters: ALLOWED_CRYPTO_IMPORTERS.filter((row) => importers.includes(row.importer)),
  buildScripts: NODE_BUILD_SCRIPT_BOUNDARIES.filter((row) => importers.includes(row.importer)),
});
const lintCrypto = (files, importers) => lintSyntheticRepo(files, cryptoRows(importers));

for (const specifier of [
  "node:crypto",
  "crypto",
  "hash-wasm",
  "@noble/hashes/sha2.js",
  "@noble/curves",
]) {
  const refused = lintCrypto({
    "packages/app/package.json": manifest("@karst/app"),
    "packages/app/src/index.ts": `import "${specifier}";\n`,
  });
  assert.ok(
    hasFailure(
      refused,
      `packages/app/src/index.ts:1 imports ${specifier}; crypto primitives come from @karst/crypto`,
    ),
    `${specifier} outside packages/crypto/src must fail; got:\n${refused.failures.join("\n")}`,
  );
}
assert.ok(
  hasFailure(
    lintCrypto({
      "packages/app/package.json": manifest("@karst/app"),
      "packages/app/src/index.ts":
        'export async function digest() { return (await import("node:crypto")).randomUUID(); }\n',
    }),
    "imports node:crypto",
  ),
  "a dynamic import is refused like a static one",
);
assert.deepEqual(
  lintCrypto({
    "packages/app/package.json": manifest("@karst/app"),
    "packages/app/src/index.ts":
      'import type { CHash } from "@noble/hashes/utils.js";\nexport type H = CHash | typeof import("node:crypto");\n',
  }).failures,
  [],
  "a type-only edge loads nothing at runtime and is not refused",
);

const insideCrypto = lintCrypto({
  "packages/crypto/package.json": manifest("@karst/crypto"),
  "packages/crypto/src/node.ts":
    'import { createHash } from "node:crypto";\nimport { createBLAKE3 } from "hash-wasm";\n' +
    'import { sha256 } from "@noble/hashes/sha2.js";\nexport { createHash, createBLAKE3, sha256 };\n',
});
assert.deepEqual(
  insideCrypto.failures,
  [],
  `packages/crypto/src may import crypto modules; got:\n${insideCrypto.failures.join("\n")}`,
);
assert.ok(
  hasFailure(
    lintCrypto({
      "packages/crypto/package.json": manifest("@karst/crypto"),
      "packages/crypto/scripts/bench.mjs": 'import "node:crypto";\n',
      "packages/crypto/src/index.ts": 'import "../scripts/bench.mjs";\n',
    }),
    "packages/crypto/scripts/bench.mjs:1 imports node:crypto",
  ),
  "only the package's src subtree owns crypto imports",
);

// browser-node's emulated node:crypto: exactly the binding file, not the worker tree.
const NODE_BINDING = `${NODE_WORKER}/guest/node-core/internal-binding/crypto.ts`;
const SANDBOX_MANIFEST = {
  "packages/browser-runtime/package.json": manifest("@karst/browser-runtime"),
};
assert.deepEqual(
  lintCrypto(
    {
      ...SANDBOX_MANIFEST,
      [NODE_BINDING]: 'import { sha256 } from "@noble/hashes/sha2.js";\nexport { sha256 };\n',
    },
    [NODE_BINDING],
  ).failures,
  [],
  "the emulated node:crypto binding may import @noble",
);
assert.ok(
  hasFailure(
    lintCrypto(
      {
        ...SANDBOX_MANIFEST,
        [NODE_BINDING]: 'import { sha256 } from "@noble/hashes/sha2.js";\nexport { sha256 };\n',
        [`${NODE_WORKER}/guest/node-core/internal-binding/zlib.ts`]:
          'import "@noble/hashes/sha2.js";\n',
      },
      [NODE_BINDING],
    ),
    "internal-binding/zlib.ts:1 imports @noble/hashes/sha2.js",
  ),
  "another module beside the binding is refused",
);
assert.ok(
  hasFailure(
    lintCrypto(
      {
        ...SANDBOX_MANIFEST,
        [NODE_BINDING]: "export const sha256 = () => 1;\n",
      },
      [NODE_BINDING],
    ),
    `stale crypto-import exemption: ${NODE_BINDING}`,
  ),
  "an exemption for a file without a crypto import is stale",
);
assert.ok(
  hasFailure(
    lintCrypto(SANDBOX_MANIFEST, [NODE_BINDING]),
    `stale crypto-import exemption: ${NODE_BINDING}`,
  ),
  "an exemption for a file the closure does not reach is stale",
);

// A build script reached through `.mjs` with a sibling `.d.mts`: the closure walks the `.mjs`.
const BUILD_PAYLOAD = "packages/browser-runtime/scripts/build-payload.mjs";
const imageWith = (edge) => ({
  ...SANDBOX_MANIFEST,
  "packages/browser-runtime/src/image.ts": edge,
  [BUILD_PAYLOAD]:
    'import { createHash } from "node:crypto";\nexport const build = () => createHash("sha256");\n',
  "packages/browser-runtime/scripts/build-payload.d.mts":
    "export declare const build: () => unknown;\n",
});
const DYNAMIC_EDGE =
  'export async function load() { return (await import("../scripts/build-payload.mjs")).build(); }\n';
const STATIC_EDGE = 'export { build } from "../scripts/build-payload.mjs";\n';
const TYPE_EDGE =
  'import type { build } from "../scripts/build-payload.mjs";\nexport type B = typeof build;\n';
for (const edge of [DYNAMIC_EDGE, STATIC_EDGE]) {
  assert.ok(
    hasFailure(lintCrypto(imageWith(edge)), `${BUILD_PAYLOAD}:1 imports node:crypto`),
    "a value edge to a .mjs with a .d.mts sibling walks the .mjs",
  );
  const exempted = lintCrypto(imageWith(edge), [BUILD_PAYLOAD]);
  assert.deepEqual(exempted.failures, [], "the exempted build script keeps node:crypto");
  assert.deepEqual(
    exempted.buildScriptBoundaries.map((entry) => entry.importer),
    [BUILD_PAYLOAD],
  );
}
const typeEdge = lintCrypto(imageWith(TYPE_EDGE));
assert.deepEqual(typeEdge.failures, [], "a type-only edge stays on the declaration");
assert.equal(
  typeEdge.reachableModules,
  2,
  "image.ts and build-payload.d.mts; the .mjs is not walked",
);

// The exempted build script is a closure boundary: its other imports are not inspected or followed.
const buildToolingFiles = {
  ...imageWith(DYNAMIC_EDGE),
  [BUILD_PAYLOAD]:
    'import { createHash } from "node:crypto";\n' +
    'import { release } from "../../karst/scripts/setup-local-release.mjs";\n' +
    "export async function build(path) { return [createHash, release, await import(path)]; }\n",
  "packages/karst/scripts/setup-local-release.mjs":
    'import "node:crypto";\nexport const release = 1;\n',
};
const unbounded = lintCrypto(buildToolingFiles);
assert.ok(
  hasFailure(
    unbounded,
    "reaches packages/karst/scripts/setup-local-release.mjs by relative path",
  ) && hasFailure(unbounded, `${BUILD_PAYLOAD}:3 uses a non-literal dynamic import`),
  "without its row the build script is an ordinary module under every rule",
);
const bounded = lintCrypto(buildToolingFiles, [BUILD_PAYLOAD]);
assert.deepEqual(
  bounded.failures,
  [],
  `the build-script boundary stops the closure; got:\n${bounded.failures.join("\n")}`,
);
assert.equal(
  bounded.reachableModules,
  2,
  "image.ts and build-payload.mjs; setup-local-release.mjs is not walked",
);

// Stale: a boundary file that no longer imports a crypto module, or that the closure never reaches.
const boundaryWithout = lintCrypto(
  {
    ...imageWith(DYNAMIC_EDGE),
    [BUILD_PAYLOAD]: 'import "node:fs";\nexport const build = () => 1;\n',
  },
  [BUILD_PAYLOAD],
);
assert.ok(
  hasFailure(boundaryWithout, `stale build-script boundary: ${BUILD_PAYLOAD}`),
  "a build-script row for a file without a crypto import is stale",
);
assert.ok(
  hasFailure(
    lintCrypto(imageWith(TYPE_EDGE), [BUILD_PAYLOAD]),
    `stale build-script boundary: ${BUILD_PAYLOAD}`,
  ),
  "a build-script row for a file the closure does not reach is stale",
);
assert.ok(
  [...ALLOWED_CRYPTO_IMPORTERS, ...NODE_BUILD_SCRIPT_BOUNDARIES].every(
    (row) => !row.importer.endsWith("/") && !row.importer.includes("*") && row.reason.length > 0,
  ),
  "crypto exemptions name exact files with a reason",
);

process.stdout.write(
  "lint-production-import-closure.test: waiver discriminates on importer, expression and kind; " +
    "stale rows fail; " +
    "a foreign root neither inherits the rows nor reports them stale; " +
    "relative CSS assets terminate only when their file exists; " +
    "fork boundary admits solid-js only and refuses @karst/solid-kernel and relative paths; " +
    "final-owner reverse edges and evaluation-fixture leaks fail; " +
    "stories are not roots and fail when production imports them; " +
    "node-worker follows local aliases and admits only scoped pinned build inputs and exact host-loaded sites; " +
    "authoring-only template modules are not roots, fail when imported, and stale rows fail; " +
    "relative imports into a sibling package fail unless a named row admits them, and stale rows fail; " +
    "internal exports admit only their named importer packages; " +
    "serving's closure reaches @karst/authoring only by exact rows, type-only edges are free, and " +
    "stale rows fail; " +
    "authoring's closure loads no pi-service.ts outside serving's composition; the main thread's closure fails a module that imports TypeScript with its chain, ratchets its compile-stack count both ways, skips only its named edges and fails a stale one; " +
    "crypto modules are refused outside packages/crypto/src except exact exempted files, a value edge " +
    "to a .mjs walks it past its .d.mts while a type-only edge does not, an exempted build script is a " +
    "closure boundary, and stale exemptions fail.\n",
);
